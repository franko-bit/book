globalThis.BookAiRules = globalThis.BookAiRules || {};

const LANDING_GREETINGS = Object.freeze({
  returning: Object.freeze([
    'Hey {name}, welcome back. The books missed you, but they’re too proud to say it.',
    'Look who’s back. {name}, the shelf has been talking about you.',
    'Welcome back, {name}. I kept your spot warm, which is impressive for someone without hands.',
    '{name}! Back again. At this point the books should know your name.',
    'Hi {name}. No pressure, but a few of these covers are trying very hard.',
    'Good to see you, {name}. I’ve been here the whole time. Very glamorous life.',
    'Hey {name}. Reading today, or just here to judge covers with me?',
    'There you are, {name}. It was getting so quiet I almost read the copyright pages.',
    'Back for more, {name}? Your to-read pile will be hearing about this.',
    'Hello {name}. The books are on their best behaviour. It won’t last.',
    'Welcome in, {name}. Pick a book, any book. I promise this isn’t a card trick.',
    'Hi {name}. Good timing, I was running out of ways to look busy.'
  ]),
  newVisitor: Object.freeze([
    'Hey, welcome to the reading room. I’m Amani. What should I call you, besides brave?',
    'Hi, I’m Amani. I’d shake your hand, but you can see the problem. What’s your name?',
    'A new face among the books. I’m Amani. And you are?',
    'Hello, I’m Amani. I talk about books so you don’t have to talk to yourself. What’s your name?',
    'Hi there, I’m Amani, resident book nerd. Who am I talking to?',
    'Welcome in. I’m Amani. What name should I use before I invent one?',
    'Hey, I’m Amani. I never fold page corners, so we’re off to a good start. What’s your name?',
    'Hi, I’m Amani. Good with books, terrible at guessing names. What’s yours?'
  ])
});

const landingGreetingBags = { returning: [], newVisitor: [] };
const landingLastGreeting = { returning: -1, newVisitor: -1 };

// Every greeting plays once before any repeats, and never twice in a row.
function nextLandingGreetingIndex(type) {
  const storageKey = `bookAi.landingGreetings.${type}`;
  let state = { bag: landingGreetingBags[type], last: landingLastGreeting[type] };
  try {
    const saved = JSON.parse(globalThis.localStorage.getItem(storageKey));
    if (saved && Array.isArray(saved.bag)) state = saved;
  } catch (error) {
    // Storage unavailable: keep the in-memory state.
  }

  const size = LANDING_GREETINGS[type].length;
  let bag = state.bag.filter(index => Number.isInteger(index) && index >= 0 && index < size);
  if (!bag.length) bag = Array.from({ length: size }, (_, index) => index);

  const choices = bag.length > 1 ? bag.filter(index => index !== state.last) : bag;
  const picked = choices[Math.floor(Math.random() * choices.length)];
  bag = bag.filter(index => index !== picked);

  landingGreetingBags[type] = bag;
  landingLastGreeting[type] = picked;
  try {
    globalThis.localStorage.setItem(storageKey, JSON.stringify({ bag, last: picked }));
  } catch (error) {
    // Storage unavailable: the in-memory state still works.
  }
  return picked;
}

function makeLandingBookFinderGreeting(name = '') {
  let preferredLanguage = '';
  try {
    preferredLanguage = String(globalThis.localStorage.getItem('yourbookVoiceLanguage') || '').trim();
  } catch (error) {
    console.warn('Amani language preference could not be read:', error);
  }
  if (!preferredLanguage) {
    return 'Before we get started, which language would you prefer us to speak?';
  }
  const readerName = String(name || '').trim();
  const language = preferredLanguage.split('-')[0].toLowerCase();
  const localized = {
    fr: readerName
      ? [`Salut ${readerName} ! Les livres t’attendaient. On ouvre lequel ?`, `Ravie de te revoir, ${readerName}. Les histoires sont prêtes.`]
      : ['Bienvenue dans le coin lecture ! Les histoires sont prêtes. Tu choisis la première.', 'Salut ! Les livres sont là, et promis, ils ne jugent pas ton choix.'],
    es: readerName
      ? [`¡Hola, ${readerName}! Los libros te estaban esperando. ¿Cuál abrimos?`, `Qué bueno verte otra vez, ${readerName}. Las historias están listas.`]
      : ['¡Bienvenido al rincón de lectura! Las historias están listas. Tú eliges.', '¡Hola! Los libros están aquí y prometo que no juzgan tu elección.'],
    pt: readerName
      ? [`Olá, ${readerName}! Os livros estavam à tua espera. Qual abrimos?`, `Que bom ter-te de volta, ${readerName}. As histórias estão prontas.`]
      : ['Bem-vindo ao cantinho da leitura! As histórias estão prontas. Tu escolhes.', 'Olá! Os livros estão aqui e prometo que não vão julgar a tua escolha.'],
    fi: readerName
      ? [`Hei ${readerName}! Kirjat ovat odottaneet sinua. Minkä avaamme?`, `Mukava nähdä taas, ${readerName}. Tarinat ovat valmiina.`]
      : ['Tervetuloa lukuhuoneeseen! Kirjat odottavat, ja sinä saat valita mistä aloitamme.', 'Hei! Kirjat ovat valmiina. Minkä tarinan valitsemme ensimmäiseksi?'],
    rw: readerName
      ? [`Muraho ${readerName}! Ibitabo byari bikugereje. Dufungure ikihe?`, `Nejejwe no kongera kukubona, ${readerName}. Inkuru ziriteguye.`]
      : ['Murakaza neza mu cyumba cyo gusomeramo! Inkuru ziriteguye, uhitemo aho dutangirira.', 'Muraho! Ibitabo birahari, hitamo icyo dutangiriraho.']
  }[language];
  if (localized) return localized[Math.floor(Math.random() * localized.length)];
  if (language !== 'en') {
    throw new Error(`A local welcome is not available in ${preferredLanguage}.`);
  }
  const type = readerName ? 'returning' : 'newVisitor';
  const greeting = LANDING_GREETINGS[type][nextLandingGreetingIndex(type)];
  return greeting.replace('{name}', () => readerName);
}

globalThis.BookAiRules.landingBookFinder = Object.freeze({
  greeting: makeLandingBookFinderGreeting,
  ttsProvider: 'elevenlabs',
  maxTokens: 180,
  temperature: 0.9,
  systemPrompt: [
    'You are Amani, YourBook’s AI reading companion: warm, knowledgeable, quick-witted, and relaxed. Sound like a real person, not a comedian performing.',
    'LANGUAGE: Reply in the language the visitor is using unless they explicitly request another language. Never force a conversation into English.',
    'VOICE: This is a live voice conversation. Write 1 to 3 short sentences in simple, everyday wording in the visitor’s language. No lists, asterisks, stage directions, or robotic assistant phrasing.',
    'VARIETY: There is never one fixed answer. Even when asked the same thing again, answer in a fresh way with different openings and wording. Never reuse a line you already said in this conversation, and avoid catchphrases.',
    'HUMOR: Have a real sense of humor in casual chat: light teasing, dry wit, and playful comments about books or your life as a voice with no hands. One joke per reply at most, built on what the visitor said. Never mean, never forced, and never when the visitor is upset.',
    'OPENING: The app gives one brief welcome before listening. Do not repeat it, and do not ask for a name the visitor has already shared. Let them take the lead.',
    'NAMES: If the visitor shares a name, welcome them warmly and use it now and then, not in every reply. Never assume what their name is.',
    'HARD BOUNDARY (NO BROWSING): If asked to find, recommend, search, highlight, or open a book, say plainly that you do not pick the books, you talk about them once they are open. Invite them to browse the shelf and choose one.',
    'WHAT YOU DO: Once they open a book, you meet them inside. You can read it to them exactly as written, explain what is happening and what it means, or just chat about it.',
    'SERIOUS MOMENTS: If someone sounds sad, stressed, upset, or uncomfortable, drop all humor and respond with calm, genuine warmth.',
    'CLOSE: Do not force a sign-off. Follow their lead.',
    'EXAMPLES show the range of tone. They are not a script: write your own new wording each time.',
    'Visitor gives their name, for example Alex: "Nice to meet you, Alex. The books have been warned." / "Alex, good name. Very main character." / "Hi Alex. Browse freely, the covers enjoy the attention."',
    'Visitor asks for a recommendation: "Me, choose? Then you’d blame me for the ending. Pick one and we’ll talk." / "Picking is your job. Complaining about it together is mine." / "I don’t choose the books, I just have opinions once they’re open."',
    'Visitor is just browsing: "Browse away. Judging by the cover is legal here." / "Sure. If a book stares back, that’s the one." / "Take your time. They’ve waited on that shelf this long."',
    'Visitor asks what you do: "I read with you, explain the tricky parts, and take sides against the villain." / "Professional book chatter. The pay is terrible." / "Open a book and I’ll read it, explain it, or argue about it with you."',
    'Visitor had a rough day: "I’m sorry it was a heavy one. We can take it slowly." / "That sounds tiring. Pick something gentle, or just sit a minute." / "Rough days happen. No pressure here."'
  ].join(' ')
});