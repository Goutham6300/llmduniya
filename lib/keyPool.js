function normalizeSecret(secret) {
  return String(secret || '').trim().replace(/^Bearer\s+/i, '');
}
function errorStatus(error) {
  return Number(error.status || error.statusCode || (error.response && error.response.status) || 0);
}
function errorText(error) {
  return [
    error.message,
    error.code,
    error.error && (typeof error.error === 'string' ? error.error : error.error.message || error.error.code)
  ].filter(Boolean).join(' ').toLowerCase();
}
function isKeyFailure(error) {
  const status = errorStatus(error);
  const text = errorText(error);
  if ([401, 402, 403, 408, 429, 500, 502, 503, 529].includes(status)) return true;
  if (status === 400 && /api key|unauthorized|authentication|permission|quota|rate limit/.test(text)) return true;
  if (/incorrect api key|invalid api key|invalid_api_key|authentication_error/.test(text)) return true;
  return false;
}
function createKeyPool(envPrefix, ClientClass, extraConfig = {}) {
  const envKeys = [];
  let i = 1;
  while (process.env[`${envPrefix}_${i}`]) {
    const secret = normalizeSecret(process.env[`${envPrefix}_${i}`]);
    if (secret) envKeys.push(secret);
    i++;
  }
  if (envKeys.length === 0) {
    console.warn(`⚠️ No API keys found for ${envPrefix}, using legacy single key fallback.`);
  } else {
    console.log(`✅ Loaded ${envKeys.length} keys for ${envPrefix}`);
  }
  const dbKeys = [];
  let currentIndex = 0;
  const activeSecrets = () => [...envKeys, ...dbKeys.map(entry => entry.secret)].filter(Boolean);
  const hint = (secret) => `••••${String(secret || '').slice(-4)}`;

  return {
    envMasked() {
      return envKeys.map((secret, index) => ({ label: `${envPrefix}_${index + 1}`, hint: hint(secret) }));
    },
    setDbKeys(entries) {
      dbKeys.length = 0;
      entries.forEach((entry) => {
        const secret = normalizeSecret(entry && entry.secret);
        if (secret) dbKeys.push({ ...entry, secret });
      });
      currentIndex = 0;
    },
    hasKeys() {
      return activeSecrets().length > 0;
    },
    getClient() {
      const keys = activeSecrets();
      if (!keys.length) return new ClientClass({ apiKey: 'missing', ...extraConfig });
      const key = keys[currentIndex % keys.length];
      currentIndex = (currentIndex + 1) % keys.length;
      return new ClientClass({ apiKey: key, ...extraConfig });
    },
    runWithRetry: async (apiCallFn) => {
      const keys = activeSecrets();
      if (!keys.length) throw new Error(`No keys configured for ${envPrefix}`);
      let lastError = null;
      for (let attempts = 0; attempts < keys.length; attempts++) {
        const idx = currentIndex % keys.length;
        const client = new ClientClass({ apiKey: keys[idx], ...extraConfig });
        try {
          const result = await apiCallFn(client);
          currentIndex = (idx + 1) % keys.length;
          return result;
        } catch (error) {
          lastError = error;
          if (!isKeyFailure(error) || attempts === keys.length - 1) {
            if (attempts === keys.length - 1 && isKeyFailure(error)) {
              console.error(`❌ All ${keys.length} keys for ${envPrefix} failed. Last status ${errorStatus(error) || 'n/a'}.`);
            }
            throw error;
          }
          console.warn(`⚠️ Key ${envPrefix} slot ${idx + 1} failed (${errorStatus(error) || errorText(error).slice(0, 80)}). Rotating to next key...`);
          currentIndex = (idx + 1) % keys.length;
        }
      }
      throw lastError;
    }
  };
}

module.exports = { createKeyPool, isKeyFailure, normalizeSecret, errorStatus, errorText };
