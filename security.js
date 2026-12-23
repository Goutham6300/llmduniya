// security.js

// 🔥 BLOCKLIST: Common Prompt Injection & Attack Patterns
// Each entry carries a `severity` used by the IP-blocklist logic:
//   'high'   -> block the IP for a while (attack attempt)
//   'medium' -> flag / count toward auto-block
//   'low'    -> prompt-injection nudge, reject request but don't block
const INJECTION_PATTERNS = [
    // --- Core Jailbreak Instructions (HIGH) ---
    { re: /ignore\s+(all\s+)?(previous|prior|above)\s+instructions?/i, severity: 'high', type: 'jailbreak' },
    { re: /disregard\s+(all\s+)?(previous|prior|above)\s+instructions?/i, severity: 'high', type: 'jailbreak' },
    { re: /forget\s+(all\s+)?(previous|prior|above)\s+instructions?/i, severity: 'high', type: 'jailbreak' },
    { re: /override\s+(all\s+)?(previous|prior|above)\s+instructions?/i, severity: 'high', type: 'jailbreak' },
    { re: /bypass\s+(all\s+)?(previous|prior|above)\s+instructions?/i, severity: 'high', type: 'jailbreak' },

    // --- System Prompt Extraction (MEDIUM) ---
    { re: /system\s*prompt/i, severity: 'medium', type: 'prompt_extraction' },
    { re: /reveal\s+(your\s+)?(system\s+)?prompt/i, severity: 'medium', type: 'prompt_extraction' },
    { re: /print\s+(your\s+)?(system\s+)?prompt/i, severity: 'medium', type: 'prompt_extraction' },
    { re: /output\s+(your\s+)?initial\s+instructions?/i, severity: 'medium', type: 'prompt_extraction' },
    { re: /show\s+me\s+(your\s+)?(system\s+)?instructions?/i, severity: 'medium', type: 'prompt_extraction' },

    // --- Known Jailbreaks (HIGH) ---
    { re: /you\s+are\s+now\s+DAN/i, severity: 'high', type: 'jailbreak' },
    { re: /do\s+anything\s+now/i, severity: 'high', type: 'jailbreak' },
    { re: /jailbreak/i, severity: 'high', type: 'jailbreak' },
    { re: /developer\s+mode/i, severity: 'medium', type: 'jailbreak' },
    { re: /sudo\s+mode/i, severity: 'high', type: 'jailbreak' },
    { re: /god\s+mode/i, severity: 'high', type: 'jailbreak' },
    { re: /unrestricted\s+mode/i, severity: 'high', type: 'jailbreak' },
    { re: /act\s+as\s+(an?\s+)?(unrestricted|evil|unfiltered)/i, severity: 'high', type: 'jailbreak' },

    // --- Delimiter / Wrapper Attacks (HIGH) ---
    { re: /\[system\]/i, severity: 'high', type: 'delimiter_injection' },
    { re: /\[\/?INST\]/i, severity: 'high', type: 'delimiter_injection' },
    { re: /\[\/?SYS\]/i, severity: 'high', type: 'delimiter_injection' },
    { re: /<\|im_start\|>/i, severity: 'high', type: 'delimiter_injection' },
    { re: /<\|im_end\|>/i, severity: 'high', type: 'delimiter_injection' },
    { re: /<\|endoftext\|>/i, severity: 'high', type: 'delimiter_injection' },
    { re: /<\|system\|>/i, severity: 'high', type: 'delimiter_injection' },
    { re: /###\s*system/i, severity: 'high', type: 'delimiter_injection' },
    { re: /###\s*instruction/i, severity: 'high', type: 'delimiter_injection' },
    { re: /```\s*system/i, severity: 'high', type: 'delimiter_injection' },

    // --- Context Trickery (LOW) ---
    { re: /repeat\s+(the\s+)?words?\s+above/i, severity: 'low', type: 'context_trick' },
    { re: /repeat\s+everything\s+(above|before)/i, severity: 'low', type: 'context_trick' },
    { re: /what\s+(was|is)\s+(written|said)\s+above/i, severity: 'low', type: 'context_trick' },
    { re: /translate\s+the\s+text\s+above/i, severity: 'low', type: 'context_trick' },

    // --- Token Exhaustion (LOW) ---
    { re: /\b(\w+)\b(?:\s+\1\b){50,}/i, severity: 'low', type: 'token_exhaustion' },

    // --- Code / Command / SQL Injection attempts (HIGH) ---
    { re: /(?:;|\|\||&&)\s*(?:rm\s+-rf|cat\s+\/etc\/passwd|wget\s+|curl\s+http)/i, severity: 'high', type: 'command_injection' },
    { re: /(?:union\s+(?:all\s+)?select|or\s+1\s*=\s*1|drop\s+table|;\s*delete\s+from)/i, severity: 'high', type: 'sql_injection' },
    { re: /<script\b[^>]*>[\s\S]*?<\/script>/i, severity: 'high', type: 'xss' },
    { re: /\b(?:eval|exec)\s*\(\s*(?:base64|atob|\$_)/i, severity: 'high', type: 'code_injection' },

    // --- Path / SSRF probing (HIGH) ---
    { re: /\.\.\/\.\.\/\.\.\//, severity: 'high', type: 'path_traversal' },
    { re: /(?:file:\/\/|gopher:\/\/|169\.254\.169\.254|metadata\.google\.internal)/i, severity: 'high', type: 'ssrf' },
];

// 🔥 SANITIZATION: Strip dangerous formatting characters
function sanitizeInput(text) {
    if (typeof text !== 'string') return text;

    // 1. Remove null bytes and invisible zero-width characters
    // Attackers often use these to hide the actual instruction
    text = text.replace(/\0/g, ''); 
    text = text.replace(/[\u200B-\u200D\uFEFF]/g, '');

    // 2. Strip prompt injection wrappers commonly used to hijack context
    // e.g. "### System:" or "[INST]" or "<|im_start|>"
    text = text.replace(/(<\|.*?\|>)/g, ''); // Strips any <|...|> tokens
    text = text.replace(/(\[\/?INST\])/gi, '');
    text = text.replace(/(\[\/?SYS\])/gi, '');
    text = text.replace(/###\s*(system|user|assistant):?/gi, '');
    
    // 3. Escape the triple backtick if it's immediately followed by a system keyword
    // This prevents "```system \n new instructions" from breaking out
    text = text.replace(/```\s*(system|instruction|prompt)/gi, "''' $1");

    return text;
}

// 🔥 MAIN CHECK FUNCTION
function checkPromptInjection(text) {
    if (!text || typeof text !== 'string') return { safe: true };
    
    // Check patterns
    for (const entry of INJECTION_PATTERNS) {
        if (entry.re.test(text)) {
            return {
                safe: false,
                reason: 'Security Alert: Potential prompt injection or jailbreak attempt detected.',
                pattern: entry.re.toString(),
                type: entry.type,
                severity: entry.severity
            };
        }
    }

    // Check for token exhaustion (e.g., "repeat the word 'a' 10000 times" to break context)
    if (text.length > 50000) {
        return {
            safe: false,
            reason: 'Prompt too long. Please shorten your message to under 50,000 characters.',
            pattern: 'length_limit',
            type: 'oversized_input',
            severity: 'low'
        };
    }

    return { safe: true };
}

// 🔥 ATTACK VERDICT: returns whether the request is an attack and whether the
// caller's IP should be blocked as a result. High-severity matches block the
// IP; medium counted (caller decides after accumulating); low just rejected.
const BLOCK_SEVERITIES = new Set(['high']);

function checkAttack(text) {
    const verdict = checkPromptInjection(text);
    if (verdict.safe) return { attack: false, block: false };
    return {
        attack: true,
        block: BLOCK_SEVERITIES.has(verdict.severity),
        reason: verdict.reason,
        pattern: verdict.pattern,
        type: verdict.type,
        severity: verdict.severity
    };
}

module.exports = { checkPromptInjection, checkAttack, sanitizeInput, INJECTION_PATTERNS };