const HINDI = [
  'जो सोचो, वही पूछो। सारे मॉडल एक ही जगह।',
  'कोड लिखो, प्लान बनाओ, सवाल पूछो — यहीं।',
  'GPT, Claude, DeepSeek — एक ही प्लेग्राउंड में।',
  'अपनी भाषा में लिखो। जवाब यहीं मिलेगा।',
  'इमेज लगाओ, मॉडल चुनो, काम शुरू करो।'
];

// Generic English fallback used when the visitor is outside India (or the
// geo lookup fails). Keeps the playground greeting line populated everywhere.
const ENGLISH = [
  'Ask in any language. Every model in one place.',
  'Write code, make a plan — all right here.',
  'GPT, Claude, DeepSeek — one playground.',
  'Drop an image, pick a model, start building.',
  'The right model for your idea, right here.'
];

const TELUGU = [
  'మీ భాషలో అడగండి. అన్ని మోడల్స్ ఒకే చోట.',
  'కోడ్ రాయండి, ప్లాన్ చేయండి — ఇక్కడే మొదలు.',
  'GPT, Claude, DeepSeek — ఒకే ప్లేగ్రౌండ్.',
  'ఫోటో పెట్టి అడగండి. పని ఇక్కడే మొదలవుతుంది.',
  'మీ ఆలోచనకు సరైన మోడల్ ఇక్కడ ఉంది.'
];

const KANNADA = [
  'ನಿಮ್ಮ ಭಾಷೆಯಲ್ಲಿ ಕೇಳಿ. ಎಲ್ಲಾ ಮಾದರಿಗಳು ಒಂದೇ ಕಡೆ.',
  'ಕೋಡ್ ಬರೆಯಿರಿ, ಯೋಜನೆ ಮಾಡಿ — ಇಲ್ಲಿಯೇ ಶುರು.',
  'GPT, Claude, DeepSeek — ಒಂದೇ ಪ್ಲೇಗ್ರೌಂಡ್.',
  'ಚಿತ್ರ ಸೇರಿಸಿ, ಮಾದರಿ ಆಯ್ಕೆಮಾಡಿ, ಕೆಲಸ ಆರಂಭಿಸಿ.',
  'ನಿಮ್ಮ ಆಲೋಚನೆಗೆ ಸರಿಯಾದ ಮಾದರಿ ಇಲ್ಲಿದೆ.'
];

const TAMIL = [
  'நீங்கள் நினைக்கும் மொழியில் கேளுங்கள். எல்லா மாடல்களும் ஒரே இடத்தில்.',
  'கோட் எழுதுங்கள், திட்டம் போடுங்கள் — இங்கேயே தொடங்குங்கள்.',
  'GPT, Claude, DeepSeek — ஒரே பிளேகிரவுண்ட்.',
  'படம் சேர்த்து கேளுங்கள். வேலை இங்கேயே தொடங்கும்.',
  'உங்கள் யோசனைக்கு சரியான மாடல் இங்கே.'
];

const MALAYALAM = [
  'നിങ്ങൾ ചിന്തിക്കുന്ന ഭാഷയിൽ ചോദിക്കൂ. എല്ലാ മോഡലുകളും ഒരിടത്ത്.',
  'കോഡ് എഴുതൂ, പ്ലാൻ ചെയ്യൂ — ഇവിടെ തുടങ്ങൂ.',
  'GPT, Claude, DeepSeek — ഒരേ പ്ലേഗ്രൗണ്ട്.',
  'ചിത്രം ചേർത്ത് ചോദിക്കൂ. ജോലി ഇവിടെ തുടങ്ങും.',
  'നിങ്ങളുടെ ആശയത്തിന് ശരിയായ മോഡൽ ഇവിടെയുണ്ട്.'
];

const MARATHI = [
  'तुम्ही विचार करता त्या भाषेत विचारा. सगळे मॉडेल्स एकाच जागी.',
  'कोड लिहा, प्लान करा — इथूनच सुरू करा.',
  'GPT, Claude, DeepSeek — एकच प्लेग्राउंड.',
  'फोटो जोडा, मॉडेल निवडा, काम सुरू करा.',
  'तुमच्या कल्पनेसाठी योग्य मॉडेल इथे आहे.'
];

const GUJARATI = [
  'તમે વિચારો તે ભાષામાં પૂછો. બધા મોડલ એક જ જગ્યાએ.',
  'કોડ લખો, પ્લાન બનાવો — અહીંથી શરૂ કરો.',
  'GPT, Claude, DeepSeek — એક જ પ્લેગ્રાઉન્ડ.',
  'ફોટો ઉમેરો, મોડલ પસંદ કરો, કામ શરૂ કરો.',
  'તમારા વિચાર માટે યોગ્ય મોડલ અહીં છે.'
];

const BENGALI = [
  'যে ভাষায় ভাবেন, সে ভাষায় জিজ্ঞাসা করুন। সব মডেল এক জায়গায়।',
  'কোড লিখুন, প্ল্যান করুন — এখান থেকেই শুরু।',
  'GPT, Claude, DeepSeek — এক প্লেগ্রাউন্ড।',
  'ছবি দিন, মডেল বেছে নিন, কাজ শুরু করুন।',
  'আপনার ভাবনার জন্য সঠিক মডেল এখানে।'
];

const PUNJABI = [
  'ਜਿਸ ਭਾਸ਼ਾ ਵਿੱਚ ਸੋਚਦੇ ਹੋ, ਉਸ ਵਿੱਚ ਪੁੱਛੋ। ਸਾਰੇ ਮਾਡਲ ਇੱਕ ਥਾਂ।',
  'ਕੋਡ ਲਿਖੋ, ਪਲਾਨ ਬਣਾਓ — ਇੱਥੋਂ ਸ਼ੁਰੂ ਕਰੋ।',
  'GPT, Claude, DeepSeek — ਇੱਕ ਪਲੇਗਰਾਊਂਡ।',
  'ਤਸਵੀਰ ਲਾਓ, ਮਾਡਲ ਚੁਣੋ, ਕੰਮ ਚਲਾਓ।',
  'ਤੁਹਾਡੇ ਵਿਚਾਰ ਲਈ ਸਹੀ ਮਾਡਲ ਇੱਥੇ ਹੈ।'
];

const ODIA = [
  'ଆପଣ ଯେଉଁ ଭାଷାରେ ଭାବନ୍ତି, ସେହି ଭାଷାରେ ପଚାରନ୍ତୁ। ସବୁ ମଡେଲ ଗୋଟିଏ ଠାରେ।',
  'କୋଡ୍ ଲେଖନ୍ତୁ, ଯୋଜନା କରନ୍ତୁ — ଏଠାରୁ ଆରମ୍ଭ କରନ୍ତୁ।',
  'GPT, Claude, DeepSeek — ଗୋଟିଏ ପ୍ଲେଗ୍ରାଉଣ୍ଡ।',
  'ଫଟୋ ଦିଅନ୍ତୁ, ମଡେଲ ବାଛନ୍ତୁ, କାମ ଆରମ୍ଭ କରନ୍ତୁ।'
];

const ASSAMESE = [
  'আপুনি ভবা ভাষাতে সোধক। সকলো মডেল একে ঠাইত।',
  'ক’ড লিখক, প্লান কৰক — ইয়াৰ পৰা আৰম্ভ কৰক।',
  'GPT, Claude, DeepSeek — এটা প্লেগ্ৰাউণ্ড।',
  'ছবি দিয়ক, মডেল বাছক, কাম আৰম্ভ কৰক।'
];

const KONKANI = [
  'तुमच्या भाशेन विचारात. सगळे मॉडेल्स एकाच सुवातेर.',
  'कोड बरोयात, प्लान करा — हांगाच सुरू करा.',
  'GPT, Claude, DeepSeek — एकच प्लेग्राउंड.',
  'फोटो जोडात, मॉडेल निवडात, काम सुरू करा.'
];

const RAJASTHANI = [
  'जे भाषा में सोचो, वै में पूछो। सगळा मॉडल एक ठौर।',
  'कोड लिखो, काम रचो — अठे सूं चालो।',
  'GPT, Claude, DeepSeek — एकच प्लेग्राउंड।',
  'फोटो लगाओ, मॉडल चुनो, काम शुरू करो।'
];

const BHOJPURI = [
  'जे भाषा में सोचीं, ओही में पूछीं। सभे मॉडल एक जगह।',
  'कोड लिखीं, प्लान बनाईं — इहाँ से शुरू करीं।',
  'GPT, Claude, DeepSeek — एगो प्लेग्राउंड में।',
  'फोटो लगाईं, मॉडल चुनीं, काम चालू करीं।'
];

const KASHMIRI = [
  'यस ज़बानस मंज़ सोचिव, तस मंज़ प्रछिव। सारे मॉडल अकिस जायि।',
  'कोड लिखिव, प्लान करिव — यति प्यठ शुरू।',
  'GPT, Claude, DeepSeek — अख प्लेग्राउंड।',
  'اپنی زبان میں پوچھو۔ سب ماڈل ایک جگہ۔'
];

const LADAKHI = [
  'རང་གི་སྐད་ནང་དྲིས། མ་དཔེ་ཚང་མ་ཆིག་སར།',
  'ཀོཌ་བྲིས། འཆར་གཞི་བཟོས། འདི་ནས་འགོ་བཙུགས།',
  'GPT, Claude, DeepSeek — རྩེད་ར་གཅིག'
];

const MANIPURI = [
  'নহাক্না খল্লিবা লোলদা হংবিয়ু। মডেল পুম্নমক মফম অমত্তদা।',
  'কোড ইশু, প্লান তৌ — মফম অসিদগি হৌরকউ।',
  'GPT, Claude, DeepSeek — প্লেগ্রাউন্দ অমত্তদা।',
  'ফটো থম্মু, মডেল খল্লু, থবক হৌরকউ।'
];

const NAGAMESE = [
  'Nishi bhasha te kobi. Model khan eke jaiga te ase.',
  'Code likhibo, plan koribo — iyat pora suru.',
  'GPT, Claude, DeepSeek — eke playground.',
  'Photo lagabo, model select koribo, kam suru.'
];

const KHASI = [
  'Kylli ha ka ktien kaba phi pyrkhat. Ki model baroh ha ka jakawei.',
  'Thoh code, pynbeit ka jingthmu — nangne nang sdang.',
  'GPT, Claude, DeepSeek — ka playground wei.',
  'Ai ka dur, jied ka model, sdang ka kam.'
];

const MIZO = [
  'I ngaihtuahna ṭawngin zawt rawh. Model zawng zawng hmun khatah.',
  'Code ziak la, ruahmanna siam la — hetah ṭan rawh.',
  'GPT, Claude, DeepSeek — playground khat chauh.',
  'Thlalak tar la, model thlang la, hna ṭan rawh.'
];

const NEPALI = [
  'जुन भाषामा सोच्नुहुन्छ, त्यही भाषामा सोध्नुहोस्। सबै मोडेल एउटै ठाउँमा।',
  'कोड लेख्नुहोस्, योजना बनाउनुहोस् — यहीँबाट सुरु गर्नुहोस्।',
  'GPT, Claude, DeepSeek — एउटै प्लेग्राउन्ड।',
  'फोटो राख्नुहोस्, मोडेल छान्नुहोस्, काम सुरु गर्नुहोस्।'
];

const BY_CODE = {
  AP: TELUGU, TS: TELUGU, TG: TELUGU,
  KA: KANNADA,
  TN: TAMIL, PY: TAMIL,
  KL: MALAYALAM, LD: MALAYALAM,
  MH: MARATHI,
  GJ: GUJARATI, DH: GUJARATI, DD: GUJARATI,
  WB: BENGALI, TR: BENGALI,
  PB: PUNJABI, CH: [...PUNJABI, ...HINDI],
  OR: ODIA, OD: ODIA,
  AS: ASSAMESE,
  GA: KONKANI,
  DL: HINDI, UP: HINDI, HR: HINDI, MP: HINDI, CT: HINDI, CG: HINDI,
  HP: HINDI, UK: HINDI, UT: HINDI, AR: HINDI, AN: HINDI,
  RJ: RAJASTHANI,
  BR: BHOJPURI,
  JH: BHOJPURI,
  JK: KASHMIRI,
  LA: LADAKHI,
  MN: MANIPURI,
  NL: NAGAMESE,
  ML: KHASI,
  MZ: MIZO,
  SK: NEPALI
};

const BY_NAME = {
  'andhra pradesh': TELUGU,
  telangana: TELUGU,
  karnataka: KANNADA,
  'tamil nadu': TAMIL,
  puducherry: TAMIL,
  kerala: MALAYALAM,
  lakshadweep: MALAYALAM,
  maharashtra: MARATHI,
  goa: KONKANI,
  gujarat: GUJARATI,
  'west bengal': BENGALI,
  tripura: BENGALI,
  punjab: PUNJABI,
  chandigarh: BY_CODE.CH,
  odisha: ODIA,
  orissa: ODIA,
  assam: ASSAMESE,
  delhi: HINDI,
  'nct of delhi': HINDI,
  'uttar pradesh': HINDI,
  haryana: HINDI,
  rajasthan: RAJASTHANI,
  'madhya pradesh': HINDI,
  bihar: BHOJPURI,
  chhattisgarh: HINDI,
  jharkhand: BHOJPURI,
  'himachal pradesh': HINDI,
  uttarakhand: HINDI,
  'jammu and kashmir': BY_CODE.JK,
  ladakh: LADAKHI,
  manipur: MANIPURI,
  nagaland: NAGAMESE,
  meghalaya: KHASI,
  mizoram: MIZO,
  sikkim: NEPALI,
  'arunachal pradesh': HINDI,
  'andaman and nicobar islands': HINDI,
  'dadra and nagar haveli': GUJARATI,
  'daman and diu': GUJARATI,
  'dadra and nagar haveli and daman and diu': GUJARATI
};

function unique(list) {
  const seen = new Set();
  const out = [];
  (list || []).forEach(item => {
    const value = String(item || '').trim();
    if (!value || seen.has(value)) return;
    seen.add(value);
    out.push(value);
  });
  return out;
}

function packForRegion(lines) {
  const taglines = unique(lines);
  return {
    greeting: '',
    greetings: [],
    taglines,
    place: ''
  };
}

function clientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  const raw = (typeof forwarded === 'string' ? forwarded.split(',')[0] : '') || req.ip || '';
  return String(raw).trim().replace(/^::ffff:/, '');
}

function isPrivateIp(ip) {
  if (!ip || ip === '::1' || ip === '127.0.0.1' || ip === '0.0.0.0') return true;
  if (ip.startsWith('10.') || ip.startsWith('192.168.') || ip.startsWith('169.254.')) return true;
  const match = ip.match(/^172\.(\d+)\./);
  if (match) {
    const block = Number(match[1]);
    if (block >= 16 && block <= 31) return true;
  }
  return ip.startsWith('fc') || ip.startsWith('fd') || ip.startsWith('fe80');
}

const cache = new Map();

async function lookup(ip) {
  const key = isPrivateIp(ip) ? 'self' : ip;
  const cached = cache.get(key);
  if (cached && Date.now() - cached.at < 6 * 60 * 60 * 1000) return cached.geo;
  const url = key === 'self' ? 'https://ipwho.is/' : `https://ipwho.is/${encodeURIComponent(ip)}`;
  const response = await fetch(url, { signal: AbortSignal.timeout(2500) });
  const data = await response.json();
  if (!data || data.success === false) return null;
  const geo = {
    city: data.city || '',
    region: data.region || '',
    regionCode: String(data.region_code || '').toUpperCase(),
    country: data.country || '',
    countryCode: String(data.country_code || '').toUpperCase()
  };
  cache.set(key, { at: Date.now(), geo });
  return geo;
}

function greetingFromGeo(geo) {
  if (!geo || geo.countryCode !== 'IN') {
    // Outside India (or geo lookup unavailable): use a generic English tagline
    // so the greeting line is always populated.
    return packForRegion(ENGLISH);
  }
  const regionName = String(geo.region || '').trim().toLowerCase();
  const lines = BY_CODE[geo.regionCode] || BY_NAME[regionName] || HINDI;
  return packForRegion(lines);
}

async function greetingForRequest(req) {
  const geo = await lookup(clientIp(req));
  return greetingFromGeo(geo);
}

module.exports = { greetingForRequest, greetingFromGeo };