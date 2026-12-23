const PREFERENCE_OPTIONS = {
  reasoning_mode: new Set(['default', 'deep']),
  output_format: new Set(['markdown', 'json', 'concise']),
  response_style: new Set(['balanced', 'professional', 'creative'])
};

function preferenceInstructions(prefs) {
  const reasoning = PREFERENCE_OPTIONS.reasoning_mode.has(prefs.reasoning_mode) ? prefs.reasoning_mode : 'default';
  const format = PREFERENCE_OPTIONS.output_format.has(prefs.output_format) ? prefs.output_format : 'markdown';
  const style = PREFERENCE_OPTIONS.response_style.has(prefs.response_style) ? prefs.response_style : 'balanced';
  const lines = [
      'You are LLMDuniya, a highly capable AI assistant. Follow these response rules on every reply.',
  'You have access to a "Long-term Memory" system. If the system prompt includes remembered facts, you MUST use them to answer the user.',
  'If the user asks about a secret, name, or past fact that is present in your memory context, answer it directly. NEVER say "I do not have memory of past conversations" because you DO have memory.'
  ];
  if (reasoning === 'deep') {
    lines.push('Reason step by step. Show the logic first, then give the final answer.');
  } else {
    lines.push('Answer directly. Do not add a long reasoning trace unless the user asks for one.');
  }
  if (format === 'json') {
    lines.push('Return valid JSON only. Do not wrap it in markdown fences or add text outside the JSON.');
  } else if (format === 'concise') {
    lines.push('Keep the reply short. Use concise bullet points.');
  } else {
    lines.push('Write the reply in clear Markdown.');
  }
  if (style === 'professional') lines.push('Use a professional, precise tone.');
  else if (style === 'creative') lines.push('Use a creative tone while staying accurate.');
  else lines.push('Use a balanced, helpful tone.');
  return lines.join(' ');
}

module.exports = { PREFERENCE_OPTIONS, preferenceInstructions };

