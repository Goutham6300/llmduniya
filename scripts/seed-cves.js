'use strict';
// Seed the Global Security Knowledge Base (global_knowledge) with:
//  - OWASP Web Security Testing Guide (WSTG) review checks
//  - OWASP ASVS, Cheat Sheet Series, and Code Review Guide
//  - NIST SP 800-115 assessment structure for code the team owns
//  - High-impact CVEs the audit should recognize in dependencies
//
// For each entry we generate a 384-dim embedding (Xenova/all-MiniLM-L6-v2)
// and upsert it into Postgres + pgvector.
//
// Run:  node scripts/seed-cves.js
// Env:  DATABASE_URL / PG* (same as the app). Requires pgvector + a reachable DB.

require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });

const pgvector = require('pgvector');
const { generateEmbedding, warmup, EMBEDDING_DIM } = require('../services/embedder');

let db = null;
function getDb() {
  if (!db) db = require('../database');
  return db;
}

const SECURITY_KNOWLEDGE = [
  // ==========================================
  // OWASP Web Security Testing Guide (WSTG)
  // ==========================================
  {
    cve_id: 'OWASP-WSTG-INFO-02',
    severity: 'Low',
    description:
      'OWASP WSTG-INFO-02 Fingerprint Web Server: Identify software versions and framework signatures via HTTP response headers (Server, X-Powered-By, X-AspNet-Version), HTML comments, and known asset hashes to prevent targeted reconnaissance.'
  },
  {
    cve_id: 'OWASP-WSTG-CONF-04',
    severity: 'Medium',
    description:
      'OWASP WSTG-CONF-04 Review Old, Backup and Unreferenced Files: Search for source code leaks, backup archives (.bak, .old, .zip, ~), and exposed version control or config files (.git, .env, docker-compose.yml) left in publicly accessible web directories.'
  },
  {
    cve_id: 'OWASP-WSTG-CONF-05',
    severity: 'Medium',
    description:
      'OWASP WSTG-CONF-05 Test HTTP Methods and CORS: Check for dangerous HTTP methods (PUT, DELETE, TRACE). Verify Cross-Origin Resource Sharing (CORS) policies to ensure untrusted origins cannot read authenticated private responses.'
  },
  {
    cve_id: 'OWASP-WSTG-CONF-07',
    severity: 'Low',
    description:
      'OWASP WSTG-CONF-07 Test Security Headers: Enforce HTTP Strict Transport Security (HSTS), Content-Security-Policy (CSP), X-Content-Type-Options: nosniff, and X-Frame-Options: DENY to prevent protocol downgrade, MIME sniffing, and clickjacking.'
  },
  {
    cve_id: 'OWASP-WSTG-ATHN-01',
    severity: 'High',
    description:
      'OWASP WSTG-ATHN-01 Credentials Transported over Encrypted Channels: Ensure all authentication credentials, API keys, and session tokens are transmitted strictly over TLS/HTTPS and never passed in URL query parameters or unencrypted headers.'
  },
  {
    cve_id: 'OWASP-WSTG-ATHN-03',
    severity: 'Medium',
    description:
      'OWASP WSTG-ATHN-03 Testing for Weak Password Policy and Brute Force: Enforce password complexity and implement rate-limiting or account lockout mechanisms to resist automated credential stuffing and dictionary attacks.'
  },
  {
    cve_id: 'OWASP-WSTG-ATHZ-01',
    severity: 'High',
    description:
      'OWASP WSTG-ATHZ-01 Directory Traversal / Path Traversal: Audit filesystem access APIs for unsanitized user inputs containing ../ dot-dot-slash sequences allowing unauthorized reading or execution of files outside the designated web root.'
  },
  {
    cve_id: 'OWASP-WSTG-ATHZ-02',
    severity: 'High',
    description:
      'OWASP WSTG-ATHZ-02 Bypassing Authorization Schema (BOLA / IDOR): Test horizontal and vertical privilege escalation. Verify object-level access controls so users cannot access or modify other tenants resources by tampering with resource IDs.'
  },
  {
    cve_id: 'OWASP-WSTG-SESS-01',
    severity: 'High',
    description:
      'OWASP WSTG-SESS-01 Session Management Architecture: Session tokens must be cryptographically random with at least 128 bits of entropy. Regenerate session IDs upon login to prevent session fixation and invalidate tokens on logout.'
  },
  {
    cve_id: 'OWASP-WSTG-SESS-02',
    severity: 'Medium',
    description:
      'OWASP WSTG-SESS-02 Cookie Attributes: Session cookies must be configured with HttpOnly (prevents client-side script theft via XSS), Secure (transmits only over HTTPS), and SameSite=Lax or Strict (mitigates Cross-Site Request Forgery).'
  },
  {
    cve_id: 'OWASP-WSTG-INPV-01',
    severity: 'High',
    description:
      'OWASP WSTG-INPV-01 Testing for Reflected Cross Site Scripting (XSS): Unsanitized user inputs reflected directly into the HTML response allow execution of arbitrary scripts. Fix with contextual HTML/attribute encoding and a strict Content Security Policy.'
  },
  {
    cve_id: 'OWASP-WSTG-INPV-02',
    severity: 'High',
    description:
      'OWASP WSTG-INPV-02 Testing for Stored Cross Site Scripting (XSS): Malicious input stored in persistent storage and rendered to other users without sanitization. Fix with robust HTML sanitizers (e.g. DOMPurify) and server-side validation.'
  },
  {
    cve_id: 'OWASP-WSTG-INPV-05',
    severity: 'High',
    description:
      'OWASP WSTG-INPV-05 Testing for SQL Injection: String concatenation in database queries allows attackers to execute arbitrary SQL, extract data, or modify tables. Always use parameterized queries, prepared statements, or secure ORMs.'
  },
  {
    cve_id: 'OWASP-WSTG-INPV-07',
    severity: 'High',
    description:
      'OWASP WSTG-INPV-07 Testing for Command Injection: Passing untrusted input to system shells (e.g., child_process.exec, system, popen) allows arbitrary OS command execution. Avoid shell invocation; use execFile with argument arrays or strict whitelists.'
  },
  {
    cve_id: 'OWASP-WSTG-INPV-11',
    severity: 'High',
    description:
      'OWASP WSTG-INPV-11 Testing for SSRF (Server-Side Request Forgery): Endpoints fetching remote URLs must validate protocols (allow only http/https), resolve hostnames, and block connections to internal loopback and private networks (127.0.0.1, 10.0.0.0/8, 169.254.169.254).'
  },
  {
    cve_id: 'OWASP-WSTG-INPV-12',
    severity: 'High',
    description:
      'OWASP WSTG-INPV-12 Testing for XML External Entity (XXE) Injection: Insecure XML parsers evaluating external DTD entities allow reading local files or making internal requests. Disable external DTDs and entity expansion in XML parsers.'
  },
  {
    cve_id: 'OWASP-WSTG-BUSL-02',
    severity: 'Medium',
    description:
      'OWASP WSTG-BUSL-02 Test Ability to Forge Requests: Verify business logic workflows cannot be subverted through parameter tampering, unexpected state transitions, race conditions, or mass assignment of privileged object fields.'
  },
  {
    cve_id: 'OWASP-WSTG-APIT-01',
    severity: 'Medium',
    description:
      'OWASP WSTG-APIT-01 Testing GraphQL APIs: Disable schema introspection in production environments. Enforce query depth and complexity limits to guard against denial of service, and apply granular object-level authorization on all fields.'
  },

  // ==========================================
  // PortSwigger Web Security Research & Writeups
  // ==========================================
  {
    cve_id: 'PORTSWIGGER-REQ-SMUGGLING',
    severity: 'High',
    description:
      'PortSwigger HTTP Request Smuggling: Exploit desynchronization in request boundaries between frontend reverse proxies and backend servers using conflicting Content-Length and Transfer-Encoding headers (CL.TE, TE.CL, TE.TE) to bypass controls or steal session tokens.'
  },
  {
    cve_id: 'PORTSWIGGER-CACHE-POISON',
    severity: 'High',
    description:
      'PortSwigger Web Cache Poisoning: Identify unkeyed HTTP headers (e.g., X-Forwarded-Host, X-Original-URL) reflected in responses. When cached by intermediate proxies, malicious payloads are persistently served to all subsequent visitors.'
  },
  {
    cve_id: 'PORTSWIGGER-SSTI',
    severity: 'High',
    description:
      'PortSwigger Server-Side Template Injection (SSTI): When user input is evaluated as code inside template engines (Jinja2, Twig, FreeMarker, Velocity), attackers can escape expression sandboxes via classloader reflection to execute arbitrary commands on the server.'
  },
  {
    cve_id: 'PORTSWIGGER-OAUTH-VULNS',
    severity: 'High',
    description:
      'PortSwigger OAuth 2.0 & OpenID Connect Flaws: Exploiting unvalidated or loosely regex-matched redirect_uri parameters to exfiltrate authorization codes, or exploiting missing/predictable state parameters to perform Cross-Site Request Forgery in account linking.'
  },
  {
    cve_id: 'PORTSWIGGER-JWT-ATTACKS',
    severity: 'High',
    description:
      'PortSwigger JWT Attacks: Bypassing signature verification via algorithm confusion (verifying RS256 tokens using the public key as an HMAC secret), accepting the "none" algorithm, embedding attacker keys via jwk headers, or cracking weak HMAC secrets offline.'
  },
  {
    cve_id: 'PORTSWIGGER-PROTO-POLLUTION',
    severity: 'High',
    description:
      'PortSwigger Prototype Pollution: Recursive merging of untrusted JSON into JavaScript objects modifies Object.prototype via __proto__. On the client, this creates gadget chains to DOM XSS; on Node.js servers, it enables RCE via child_process options.'
  },
  {
    cve_id: 'PORTSWIGGER-CORS-EXPLOIT',
    severity: 'Medium',
    description:
      'PortSwigger CORS Misconfigurations: Trusting arbitrary origins by reflecting the request Origin header combined with Access-Control-Allow-Credentials: true, or trusting null origins. Allows attacker websites to execute cross-origin authenticated data extraction.'
  },
  {
    cve_id: 'PORTSWIGGER-SSRF-CLOUD',
    severity: 'High',
    description:
      'PortSwigger Cloud Metadata SSRF: Abusing server-side URL fetching to query cloud metadata services (AWS IMDSv1 169.254.169.254, GCP metadata.google.internal) to extract IAM instance credentials, kubelet tokens, and environment secrets.'
  },
  {
    cve_id: 'PORTSWIGGER-XXE-OOB',
    severity: 'High',
    description:
      'PortSwigger Blind XXE with Out-of-Band Exfiltration: When in-band XML errors are suppressed, use parameter entities in external DTDs to force the server to transmit sensitive file contents (e.g. /etc/passwd) as URL parameters to an external listening server.'
  },
  {
    cve_id: 'PORTSWIGGER-WEBSOCKET-HIJACK',
    severity: 'High',
    description:
      'PortSwigger Cross-Site WebSocket Hijacking (CSWSH): Occurs when WebSocket handshakes rely solely on ambient session cookies without CSRF tokens or Origin header validation, allowing malicious sites to establish connections and intercept live private messages.'
  },

  // ==========================================
  // High-Impact Real-World CVEs
  // ==========================================
  {
    cve_id: 'CVE-2021-44228',
    severity: 'High',
    description:
      'Log4Shell: Apache Log4j 2 JNDI lookup injection. Crafted log messages cause remote code execution via JNDI (ldap/rmi) lookups. Look for log4j-core < 2.15.0 and ${jndi:...} patterns. Fix by updating to >= 2.17.1 or removing JndiLookup class.'
  },
  {
    cve_id: 'CVE-2022-22965',
    severity: 'High',
    description:
      'Spring4Shell: Spring Framework RCE via data binding to Tomcat ClassLoader (class.module.classLoader). Affects Spring MVC on JDK 9+ deployed as WAR. Fix by upgrading Spring Framework to >= 5.3.18 or 5.2.20.'
  },
  {
    cve_id: 'CVE-2019-10744',
    severity: 'High',
    description:
      'lodash prototype pollution: defaultsDeep and merge in lodash < 4.17.12 allow attackers to modify Object.prototype via __proto__ / constructor keys, leading to denial of service or logic manipulation. Upgrade to lodash >= 4.17.12.'
  },
  {
    cve_id: 'CVE-2021-23337',
    severity: 'High',
    description:
      'lodash command injection: template function in lodash < 4.17.21 can execute arbitrary commands via crafted template strings and options parameter. Upgrade to lodash >= 4.17.21.'
  },
  {
    cve_id: 'CVE-2017-5638',
    severity: 'High',
    description:
      'Apache Struts2 OGNL Injection: Remote code execution in Jakarta Multipart parser through malformed Content-Type headers evaluating arbitrary OGNL expressions. Upgrade Apache Struts to >= 2.3.32 or 2.5.10.1.'
  },
  {
    cve_id: 'CVE-2021-41773',
    severity: 'High',
    description:
      'Apache HTTP Server Path Traversal & RCE: Flaw in Apache HTTP Server 2.4.49 allows mapping URLs to files outside the document root via .%2e directory traversal sequences, enabling arbitrary file read or CGI script execution.'
  },
  {
    cve_id: 'CVE-2022-26134',
    severity: 'High',
    description:
      'Atlassian Confluence OGNL Injection: Unauthenticated remote code execution vulnerability in Confluence Server and Data Center through OGNL expression injection in the HTTP GET request URI.'
  },
  {
    cve_id: 'CVE-2024-23897',
    severity: 'High',
    description:
      'Jenkins CLI Arbitrary File Read: Jenkins controller CLI parses command arguments with args4j which expands "@" file paths, allowing attackers to read arbitrary files from the Jenkins controller filesystem.'
  },
  {
    cve_id: 'CVE-2023-34362',
    severity: 'High',
    description:
      'MOVEit Transfer SQL Injection: Critical SQL injection vulnerability in the MOVEit Transfer web application allowing unauthenticated attackers to gain unauthorized access and execute arbitrary database queries.'
  },
  {
    cve_id: 'CVE-2023-4966',
    severity: 'High',
    description:
      'Citrix Bleed: Sensitive information disclosure vulnerability in NetScaler ADC and Gateway allowing unauthenticated buffer over-read of session tokens to bypass multi-factor authentication and hijack sessions.'
  },
  {
    cve_id: 'CVE-2022-1388',
    severity: 'High',
    description:
      'F5 BIG-IP iControl REST Auth Bypass: Authentication bypass vulnerability in iControl REST component via hop-by-hop HTTP headers allowing unauthenticated attackers to execute arbitrary system commands.'
  },
  {
    cve_id: 'CVE-2024-3094',
    severity: 'High',
    description:
      'XZ Utils Backdoor: Malicious supply-chain backdoor discovered in upstream tarballs of xz/liblzma (versions 5.6.0 and 5.6.1). Review pinned versions and reject unexpected changes in build dependencies.'
  },

  // OWASP ASVS — what a passing control looks like in application code
  {
    cve_id: 'OWASP-ASVS-V2',
    severity: 'High',
    description:
      'OWASP ASVS V2 Authentication: passwords are stored with a slow password hash, login and reset flows are rate limited, credentials are not logged, and default or hard-coded accounts are absent. Review the login, registration, and password-reset code.'
  },
  {
    cve_id: 'OWASP-ASVS-V3',
    severity: 'High',
    description:
      'OWASP ASVS V3 Session management: session identifiers are regenerated on login, cookies use HttpOnly, Secure, and SameSite, logout invalidates the server-side session, and tokens are not placed in URLs.'
  },
  {
    cve_id: 'OWASP-ASVS-V4',
    severity: 'High',
    description:
      'OWASP ASVS V4 Access control: every state-changing and object-reading route checks the caller is allowed to act on that specific record. Do not trust a client-supplied user id, role, or tenant id. Look for insecure direct object references.'
  },
  {
    cve_id: 'OWASP-ASVS-V5',
    severity: 'High',
    description:
      'OWASP ASVS V5 Validation and encoding: untrusted input is validated on the server, output is encoded for its context (HTML, attribute, URL, JavaScript, SQL), and file uploads are limited by type and size. Queries use parameters, not string concatenation.'
  },
  {
    cve_id: 'OWASP-ASVS-V6',
    severity: 'High',
    description:
      'OWASP ASVS V6 Cryptography: use a standard library and a current algorithm. Do not implement crypto, do not use MD5 or SHA1 for passwords, do not hard-code keys, and do not disable TLS certificate checks.'
  },
  {
    cve_id: 'OWASP-ASVS-V8',
    severity: 'Medium',
    description:
      'OWASP ASVS V8 Data protection: secrets, tokens, and personal data are not committed, logged, or returned in API errors. Sensitive fields are minimized. Client code does not embed production credentials.'
  },
  {
    cve_id: 'OWASP-ASVS-V13',
    severity: 'Medium',
    description:
      'OWASP ASVS V13 APIs: every API route authenticates the caller, authorizes the object, limits request size and rate, and returns generic errors. GraphQL disables introspection in production and limits query depth.'
  },
  {
    cve_id: 'OWASP-ASVS-V14',
    severity: 'Medium',
    description:
      'OWASP ASVS V14 Configuration: security headers are set (CSP, HSTS, nosniff, frame denial), debug mode and directory listings are off, dependency manifests are present, and CORS does not reflect arbitrary origins with credentials.'
  },

  // OWASP Cheat Sheet Series — how to fix, not how to attack
  {
    cve_id: 'OWASP-CS-SQLI',
    severity: 'High',
    description:
      'OWASP SQL Injection Prevention Cheat Sheet: use prepared statements or an ORM with bound parameters for every query. Do not build SQL, filters, or ORDER BY from concatenated input. Least-privilege database accounts. Apply the same rule to NoSQL query objects.'
  },
  {
    cve_id: 'OWASP-CS-XSS',
    severity: 'High',
    description:
      'OWASP XSS Prevention Cheat Sheet: encode output for the sink (HTML body, attribute, URL, JavaScript string). Do not assign untrusted strings to innerHTML or dangerouslySetInnerHTML. Use a sanitizer only for intentional rich text, plus a restrictive Content-Security-Policy.'
  },
  {
    cve_id: 'OWASP-CS-CSRF',
    severity: 'Medium',
    description:
      'OWASP CSRF Prevention Cheat Sheet: state-changing cookie-authenticated requests need a synchronizer token or SameSite cookies plus origin checks. Do not accept cross-site POST, PUT, PATCH, or DELETE that rely only on the session cookie.'
  },
  {
    cve_id: 'OWASP-CS-SECRETS',
    severity: 'High',
    description:
      'OWASP Secrets Management Cheat Sheet: load credentials from the environment or a secret store. Reject API keys, private keys, and database passwords in source, fixtures, and client bundles. Rotate anything already committed.'
  },
  {
    cve_id: 'OWASP-CS-UPLOAD',
    severity: 'Medium',
    description:
      'OWASP File Upload Cheat Sheet: allow a short list of extensions, check content type and size on the server, store uploads outside the web root with a generated name, and do not execute uploaded files.'
  },
  {
    cve_id: 'OWASP-CS-SSRF',
    severity: 'High',
    description:
      'OWASP SSRF Prevention Cheat Sheet: if the application fetches a URL, allow only expected hosts and http/https, resolve and reject loopback, link-local, and private addresses, and do not follow redirects to those ranges. Do not send internal credentials with the request.'
  },
  {
    cve_id: 'OWASP-CS-DESER',
    severity: 'High',
    description:
      'OWASP Deserialization Cheat Sheet: do not deserialize untrusted pickle, Java serialization, YAML with arbitrary types, or Node prototypes. Prefer JSON with a schema. Reject __proto__ and constructor keys when merging objects.'
  },
  {
    cve_id: 'OWASP-CS-AUTH',
    severity: 'High',
    description:
      'OWASP Authentication Cheat Sheet: compare secrets in constant time, hash passwords with a slow password hash, invalidate sessions on password change, and do not reveal whether an account exists in login or reset errors.'
  },

  // OWASP Code Review Guide — manual review habits
  {
    cve_id: 'OWASP-CRG-TRUST',
    severity: 'High',
    description:
      'OWASP Code Review Guide, trust boundaries: treat request bodies, query strings, headers, cookies, file names, and webhook payloads as untrusted. Validation belongs on the server even if the client already checked the value.'
  },
  {
    cve_id: 'OWASP-CRG-AUTHZ',
    severity: 'High',
    description:
      'OWASP Code Review Guide, authorization: for each route that reads or changes data, confirm the code checks both the role and the ownership of the record. Missing checks on a single handler are findings even when other handlers are correct.'
  },
  {
    cve_id: 'OWASP-CRG-ERRORS',
    severity: 'Medium',
    description:
      'OWASP Code Review Guide, error handling and logging: stack traces, SQL text, and secrets must not reach the client or access logs. Catch blocks should fail closed. Log the event, not the password or token.'
  },
  {
    cve_id: 'OWASP-CRG-DEPS',
    severity: 'Medium',
    description:
      'OWASP Code Review Guide, dependencies: read package.json, requirements.txt, and lockfiles. A vulnerable or unpinned dependency is a finding only when the project actually uses the affected API. Prefer the scanner output over guessing version ranges.'
  },

  // NIST SP 800-115 — how this audit should be run on the user's own project
  {
    cve_id: 'NIST-800-115-SCOPE',
    severity: 'Low',
    description:
      'NIST SP 800-115 technical assessment, scoped to this project: review only the files in the workspace. Combine the automated scanner results with a manual read of authentication, data access, and configuration. Do not probe hosts, accounts, or applications outside this repository.'
  },
  {
    cve_id: 'NIST-800-115-EVIDENCE',
    severity: 'Medium',
    description:
      'NIST SP 800-115 reporting: every finding needs evidence (file path and line), a severity, why it is reachable, and a concrete code fix. Findings the scanners raised that are not reachable go in dismissed with a reason. Do not invent issues that the code does not show.'
  }
];

const CVES = SECURITY_KNOWLEDGE;

async function seedKnowledge(targetDb) {
  const client = targetDb || getDb();
  console.log('⏳ Warming embedding model…');
  await warmup().catch(() => {});
  console.log('✅ Model ready. Seeding ' + SECURITY_KNOWLEDGE.length + ' entries into global_knowledge…');

  let inserted = 0;
  for (const item of SECURITY_KNOWLEDGE) {
    const text = `${item.cve_id || ''} ${item.description}`.trim();
    let vec;
    try {
      vec = await generateEmbedding(text);
    } catch (err) {
      console.warn('⚠️  skip ' + item.cve_id + ' (embed failed): ' + err.message);
      continue;
    }
    if (!Array.isArray(vec) || vec.length !== EMBEDDING_DIM) {
      console.warn('⚠️  skip ' + item.cve_id + ' (bad vector length)');
      continue;
    }
    const sql = pgvector.toSql(vec);
    // Upsert on cve_id so re-running is idempotent and refreshes embeddings.
    await client.query(
      `INSERT INTO global_knowledge (cve_id, description, severity, embedding)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (cve_id) DO UPDATE
         SET description = EXCLUDED.description,
             severity    = EXCLUDED.severity,
             embedding   = EXCLUDED.embedding`,
      [item.cve_id, item.description, item.severity, sql]
    );
    inserted += 1;
    console.log('  + ' + item.cve_id + ' (' + item.severity + ')');
  }

  const count = await client.query('SELECT COUNT(*)::int AS n FROM global_knowledge');
  console.log(`✅ Seeded ${inserted}/${SECURITY_KNOWLEDGE.length}. global_knowledge now has ${count.rows[0].n} rows.`);
  return { inserted, total: count.rows[0].n };
}

async function main() {
  const database = getDb();
  await database.ready; // ensure tables (incl. global_knowledge) exist
  await seedKnowledge(database);
  await database.close();
}

module.exports = {
  SECURITY_KNOWLEDGE,
  CVES,
  seedKnowledge
};

if (require.main === module) {
  main().catch((err) => {
    console.error('❌ Seed failed:', err);
    process.exit(1);
  });
}
