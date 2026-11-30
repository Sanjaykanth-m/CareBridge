// All clinical examples are fictional. Language listings describe the product
// target; they do not promise that the live backend supports every language.
export const LANGUAGES = [
  { code: 'as-IN', name: 'Assamese', native: 'অসমীয়া' },
  { code: 'bn-IN', name: 'Bengali', native: 'বাংলা' },
  { code: 'brx-IN', name: 'Bodo', native: 'बड़ो' },
  { code: 'doi-IN', name: 'Dogri', native: 'डोगरी' },
  { code: 'en-IN', name: 'Indian English', native: 'English' },
  { code: 'gu-IN', name: 'Gujarati', native: 'ગુજરાતી' },
  { code: 'hi-IN', name: 'Hindi', native: 'हिन्दी' },
  { code: 'kn-IN', name: 'Kannada', native: 'ಕನ್ನಡ' },
  { code: 'ks-IN', name: 'Kashmiri', native: 'کٲشُر' },
  { code: 'kok-IN', name: 'Konkani', native: 'कोंकणी' },
  { code: 'mai-IN', name: 'Maithili', native: 'मैथिली' },
  { code: 'ml-IN', name: 'Malayalam', native: 'മലയാളം' },
  { code: 'mni-IN', name: 'Manipuri', native: 'ꯃꯤꯇꯩ ꯂꯣꯟ' },
  { code: 'mr-IN', name: 'Marathi', native: 'मराठी' },
  { code: 'ne-IN', name: 'Nepali', native: 'नेपाली' },
  { code: 'or-IN', name: 'Odia', native: 'ଓଡ଼ିଆ' },
  { code: 'pa-IN', name: 'Punjabi', native: 'ਪੰਜਾਬੀ' },
  { code: 'sa-IN', name: 'Sanskrit', native: 'संस्कृतम्' },
  { code: 'sat-IN', name: 'Santali', native: 'ᱥᱟᱱᱛᱟᱲᱤ' },
  { code: 'sd-IN', name: 'Sindhi', native: 'سنڌي' },
  { code: 'ta-IN', name: 'Tamil', native: 'தமிழ்' },
  { code: 'te-IN', name: 'Telugu', native: 'తెలుగు' },
  { code: 'ur-IN', name: 'Urdu', native: 'اردو' },
];

export const SCENARIOS = [
  {
    id: 'hindi',
    name: 'Hindi ↔ English',
    parentLang: 'hi-IN',
    therapistLang: 'en-IN',
    turns: [
      {
        speaker: 'therapist',
        source: 'What concerns you about your child’s communication?',
        translation: 'आपके बच्चे के बोलने या अपनी बात बताने को लेकर आपको क्या चिंता है?',
      },
      {
        speaker: 'parent',
        source: 'मेरा बेटा तीन साल का है। घर पर कुछ words बोलता है, लेकिन school में नहीं बोलता।',
        translation: 'My son is three years old. He says a few words at home, but does not speak at school.',
        misheard: 'मेरा बेटा दो साल का है। घर पर कुछ words बोलता है, लेकिन school में नहीं बोलता।',
        correction: 'तीन साल, दो साल नहीं।',
      },
      {
        speaker: 'therapist',
        source: 'When did you first notice that difference, and which language do you use at home?',
        translation: 'आपने यह अंतर पहली बार कब देखा, और आप घर पर कौन सी भाषा बोलते हैं?',
      },
      {
        speaker: 'parent',
        source: 'लगभग छह महीने पहले। घर पर हम हिंदी बोलते हैं।',
        translation: 'About six months ago. We speak Hindi at home.',
        noise: true,
      },
      {
        speaker: 'therapist',
        source: 'At the next visit, let’s talk about examples of how he communicates at home and at school.',
        translation: 'अगली मुलाक़ात में हम इस बात के उदाहरणों पर चर्चा करेंगे कि वह घर और स्कूल में अपनी बात कैसे बताता है।',
      },
    ],
  },
  {
    id: 'tamil',
    name: 'Tamil ↔ English',
    parentLang: 'ta-IN',
    therapistLang: 'en-IN',
    turns: [
      {
        speaker: 'therapist',
        source: 'What concerns you about your child’s communication?',
        translation: 'உங்கள் குழந்தை பேசுவது அல்லது தன் கருத்தைத் தெரிவிப்பது பற்றி உங்களுக்கு என்ன கவலை இருக்கிறது?',
      },
      {
        speaker: 'parent',
        source: 'என் மகனுக்கு நான்கு வயது. வீட்டில் சில words பேசுகிறான், ஆனால் school-ல் பேசுவதில்லை.',
        translation: 'My son is four years old. He says a few words at home, but does not speak at school.',
        misheard: 'என் மகனுக்கு ஐந்து வயது. வீட்டில் சில words பேசுகிறான், ஆனால் school-ல் பேசுவதில்லை.',
        correction: 'நான்கு வயது, ஐந்து வயது இல்லை.',
      },
      {
        speaker: 'therapist',
        source: 'When did you first notice that difference, and which language do you use at home?',
        translation: 'இந்த வேறுபாட்டை முதலில் எப்போது கவனித்தீர்கள்? வீட்டில் எந்த மொழி பேசுகிறீர்கள்?',
      },
      {
        speaker: 'parent',
        source: 'சுமார் மூன்று மாதங்களுக்கு முன்பு. வீட்டில் நாங்கள் தமிழ் பேசுகிறோம்.',
        translation: 'About three months ago. We speak Tamil at home.',
        noise: true,
      },
      {
        speaker: 'therapist',
        source: 'At the next visit, let’s talk about examples of how he communicates at home and at school.',
        translation: 'அடுத்த சந்திப்பில் அவர் வீட்டிலும் பள்ளியிலும் எப்படித் தன் கருத்தைத் தெரிவிக்கிறார் என்பதற்குச் சில உதாரணங்களைப் பற்றிப் பேசுவோம்.',
      },
    ],
  },
];
