import type { Question } from './judge';
import { sanitizeLocalLocation, type LocalLocation } from './location';

export const CATEGORIES = ['History', 'Geography', 'Science', 'Current Events', 'Music & Film', 'Local'] as const;
export type Category = (typeof CATEGORIES)[number];

export const DIFFICULTIES = ['Easy', 'Normal', 'Hard'] as const;
export type Difficulty = (typeof DIFFICULTIES)[number];

export interface GameConfig {
  rounds: number; // 1..5
  questionsPerRound: number; // 5..10
  categories: Category[];
  difficulties: Difficulty[];
  hostPlays: boolean;
  localLocation?: LocalLocation;
}

export interface GeneratedQuestion extends Question {
  round: number; // 1..rounds
  difficulty: Difficulty;
}

const RSS_FEEDS = [
  { source: 'BBC', url: 'https://feeds.bbci.co.uk/news/world/rss.xml' },
  { source: 'NPR', url: 'https://feeds.npr.org/1001/rss.xml' },
  { source: 'BBC Top', url: 'https://feeds.bbci.co.uk/news/rss.xml' },
];

const GEN_TIMEOUT_MS = 35_000;
const RSS_TIMEOUT_MS = 4_500;

// Skip graphic/tragic breaking-news stories so Current Events trivia stays fun and doesn't trip AI safety refusals.
const SKIP_HEADLINE_RE =
  /\b(abused?|murder|kill(?:ed|ing|s)?|dead|deaths?|massacre|shooting|raped?|assault|suicide|terror(?:ist|ism)?|bomb(?:ed|ing)?|hostage|slain|casualties|genocide)\b/i;

// Diverse subtopic angles per category so consecutive games explore completely different subjects.
const SUBTOPICS: Record<Exclude<Category, 'Current Events' | 'Local'>, readonly string[]> = {
  History: [
    'Ancient Greece or Classical Athens',
    'The Roman Republic or Roman Empire',
    'Ancient Egypt, Pharaohs, or Nubia',
    'Mesopotamia, Babylon, or Ancient Persia',
    'Medieval Europe, Castles, or the Crusades',
    'The Renaissance or Age of Enlightenment',
    'The Age of Exploration & Famous Voyages',
    'Asian Empires & Dynasties (China, Japan, India, Mongolia)',
    'Mesoamerican or Andean Civilizations (Maya, Aztec, Inca)',
    'The American Revolution or Founding Era (not George Washington)',
    '19th-Century Europe or the Victorian Era',
    'The Industrial Revolution & Historic Inventions',
    'World War I',
    'World War II',
    'The Cold War & 20th-Century Geopolitics',
    'The Space Race & Aviation Pioneers',
    'Civil Rights, Suffrage, & Social Movements',
    'Famous Treaties, Constitutions, or Historic Documents',
    'Archaeological Discoveries & Lost Cities',
    'African Kingdoms & Colonial/Post-Colonial History',
    'The Ottoman Empire or Middle Eastern History',
    'Maritime History, Pirates, or Famous Shipwrecks',
    'Famous Scientists, Explorers, or Medical Pioneers in History',
    '1970s–1990s World History Milestones',
    'Monarchies, Royal Dynasties, or Historic Revolutions',
    'Ancient Silk Road & World Trade History',
  ],
  Geography: [
    'World Capital Cities',
    'Major Mountain Ranges & Famous Peaks',
    'Great Rivers, Deltas, & River Basins',
    'Islands, Archipelagos, & Island Nations',
    'Landlocked Countries & Unique Borders',
    'Straits, Canals, & Maritime Chokepoints',
    'Oceans, Seas, Gulfs, & Bays',
    'Lakes, Waterfalls, & Fjords',
    'European Countries, Regions, or Cities',
    'African Countries, Landmarks, or Rivers',
    'Asian Countries, Megacities, or Peninsulas',
    'South American & Central American Geography',
    'North American States, Provinces, & National Parks',
    'Australia, New Zealand, & Oceania',
    'Volcanoes, Tectonic Features, & Ring of Fire',
    'Famous Architectural or UNESCO World Heritage Landmarks',
    'Biomes, Rainforests, Tundras, & Plateaus',
    'Microstates, Enclaves, & Overseas Territories',
    'Time Zones, Equator, Tropics, & Poles',
    'Historic Trade Ports & Coastal Cities',
    'Deserts & Arid Regions (outside the Sahara)',
    'Mountain Passes, Valleys, & Canyons',
  ],
  Science: [
    'Astronomy, Moons, Exoplanets, & Galaxies',
    'Chemistry & Elements of the Periodic Table',
    'Classical Physics, Motion, & Thermodynamics',
    'Quantum Mechanics, Relativity, or Particle Physics',
    'Human Anatomy & Physiology',
    'Medicine, Vaccines, & Landmark Medical Breakthroughs',
    'Genetics, DNA, & Molecular Biology',
    'Marine Biology & Deep-Sea Life',
    'Zoology, Insects, Birds, & Animal Adaptations',
    'Dinosaurs, Fossils, & Paleontology',
    'Weather, Storms, & Atmospheric Science',
    'Geology, Rocks, Minerals, & Plate Tectonics',
    'Space Exploration, Probes, & Telescopes',
    'Computer Science, Computing History, & Algorithms',
    'Electricity, Magnetism, & Electronics',
    'Optics, Light, Color, & Sound Waves',
    'Microbiology, Fungi, & Bacteria',
    'Botany, Trees, & Plant Biology (not photosynthesis or transpiration)',
    'Mathematics, Famous Theorems, & Geometry',
    'Engineering, Materials Science, & Bridges/Energy',
    'Neuroscience, Senses, & Human Cognition',
    'Nobel Prize-Winning Scientific Discoveries',
  ],
  'Music & Film': [
    '1970s & 1980s Classic Cinema',
    '1990s & 2000s Blockbusters & Cult Hits',
    'Academy Award / Best Picture Winners',
    'Animated Movies (Pixar, Disney, Studio Ghibli)',
    'Sci-Fi & Fantasy Film Franchises',
    'Famous Film Directors & Cinematographers',
    'Iconic Movie Soundtracks & Film Composers',
    'Classic Rock & Roll Legends (1950s–1970s)',
    '1980s & 1990s Pop, New Wave, or Grunge',
    'Hip-Hop, Rap, & R&B Milestones',
    'Jazz, Blues, & Soul Icons',
    'Classical Composers, Opera, & Orchestral Instruments',
    'Broadway Musicals & Stage-to-Screen Adaptations',
    'Horror, Suspense, & Hitchcock-style Thrillers',
    'Comedy Movies & Iconic Sitcoms',
    'British Invasion, Indie, & Alternative Rock',
    'Country, Folk, & Americana Music',
    'Famous Movie Quotes, Fictional Characters, or Villains',
    'Grammy Award Records & Iconic Albums',
    'Prestige TV Series & Streaming Drama Hits',
    'Music Theory, Genres, & World Music Traditions',
    '2010s–2020s Acclaimed Films & Pop Stars',
  ],
};

const LOCAL_SUBTOPICS: readonly string[] = [
  'Notable local or regional history, founding, or historic events in or near {place}',
  'Famous people, athletes, inventors, musicians, or authors from {place} or {region}',
  'Rivers, lakes, mountains, parks, or natural landmarks near {place} or in {region}',
  'State or regional capital, nickname, motto, flag, or official symbols of {region}',
  'Iconic local or regional foods, festivals, or cultural traditions in {place} and {region}',
  'Sports teams, universities, or famous stadiums/venues in {region}',
  'Movies, TV shows, books, or songs famously set in {place} or {region}',
  'Famous architecture, bridges, museums, or historic sites in {place} or {region}',
  'Major industries, companies, or innovations associated with {place} or {region}',
  'Neighboring cities, counties, waterways, or bordering states/regions around {place}',
  'Native wildlife, trees, or natural wonders of {region}',
  'Famous political leaders, historical figures, or milestones from {region}',
  'Well-known highways, railroads, canals, or transportation history in {region}',
  'Tourism landmarks, resorts, or national/state parks in {region}',
];

function randomInt(max: number): number {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return buf[0] % max;
}

function shuffle<T>(items: readonly T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export function parseGameConfig(raw: Record<string, unknown>): { ok: true; config: GameConfig } | { ok: false; error: string } {
  const rounds = Number(raw.rounds);
  if (!Number.isInteger(rounds) || rounds < 1 || rounds > 5) {
    return { ok: false, error: 'Number of rounds must be between 1 and 5.' };
  }
  const questionsPerRound = Number(raw.questionsPerRound);
  if (!Number.isInteger(questionsPerRound) || questionsPerRound < 5 || questionsPerRound > 10) {
    return { ok: false, error: 'Questions per round must be between 5 and 10.' };
  }

  const rawCats = Array.isArray(raw.categories) ? raw.categories : [];
  const categories = [...new Set(rawCats.map(String))].filter((c): c is Category =>
    (CATEGORIES as readonly string[]).includes(c),
  );
  if (!categories.length) {
    return { ok: false, error: 'Select at least one category.' };
  }

  const rawDiffs = Array.isArray(raw.difficulties) ? raw.difficulties : [];
  const difficulties = [...new Set(rawDiffs.map(String))].filter((d): d is Difficulty =>
    (DIFFICULTIES as readonly string[]).includes(d),
  );
  if (!difficulties.length) {
    return { ok: false, error: 'Select at least one difficulty.' };
  }

  const hostPlays = raw.hostPlays !== false;
  const localLocation = sanitizeLocalLocation(raw.localLocation);
  if (categories.includes('Local') && !localLocation) {
    return { ok: false, error: 'Location or ZIP code is required for the Local category.' };
  }
  return {
    ok: true,
    config: {
      rounds,
      questionsPerRound,
      categories,
      difficulties,
      hostPlays,
      ...(localLocation ? { localLocation } : {}),
    },
  };
}

// ---------- Live RSS headlines for Current Events ----------

function decodeEntities(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&apos;|&#39;|&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/\s+/g, ' ')
    .trim();
}

function parseRssItems(xml: string, source: string): { title: string; summary: string; source: string }[] {
  const out: { title: string; summary: string; source: string }[] = [];
  const itemRe = /<item\b[^>]*>([\s\S]*?)<\/item>/gi;
  let m: RegExpExecArray | null;
  while ((m = itemRe.exec(xml)) !== null) {
    const block = m[1];
    const titleM = block.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
    const descM = block.match(/<description\b[^>]*>([\s\S]*?)<\/description>/i);
    const title = titleM ? decodeEntities(titleM[1]) : '';
    const summary = descM ? decodeEntities(descM[1]) : '';
    if (title && title.length >= 15 && !SKIP_HEADLINE_RE.test(`${title} ${summary}`)) {
      out.push({ title: title.slice(0, 150), summary: summary.slice(0, 180), source });
    }
  }
  return out;
}

/** Fetch fresh headlines from public news RSS feeds and shuffle them so games don't reuse the same top story. */
export async function fetchCurrentEventsHeadlines(): Promise<string[]> {
  const lists = await Promise.all(
    RSS_FEEDS.map(async ({ source, url }) => {
      try {
        const res = await fetch(url, {
          headers: { 'User-Agent': 'Inquizzitah-Trivia/1.0 (+https://inquizzitah.cfegela.workers.dev)' },
          signal: AbortSignal.timeout(RSS_TIMEOUT_MS),
        });
        if (!res.ok) return [];
        const xml = await res.text();
        return parseRssItems(xml, source).slice(0, 14);
      } catch {
        return [];
      }
    }),
  );

  const merged: string[] = [];
  const seen = new Set<string>();
  const maxLen = Math.max(0, ...lists.map((l) => l.length));
  for (let i = 0; i < maxLen && merged.length < 30; i++) {
    for (const list of lists) {
      const item = list[i];
      if (!item) continue;
      const key = item.title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().slice(0, 40);
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(item.summary ? `[${item.source}] ${item.title} — ${item.summary}` : `[${item.source}] ${item.title}`);
      if (merged.length >= 30) break;
    }
  }
  return shuffle(merged);
}

// ---------- Workers AI Question Generation ----------

interface SlotSpec {
  category: Category;
  difficulty: Difficulty;
  angle: string;
}

export interface SubtopicDecks {
  decks: Map<Category, string[]>;
  headlineCursor: number;
}

/** Create fresh shuffled subtopic decks for a single game so no two slots share an angle. */
export function createSubtopicDecks(): SubtopicDecks {
  const decks = new Map<Category, string[]>();
  for (const cat of Object.keys(SUBTOPICS) as Exclude<Category, 'Current Events' | 'Local'>[]) {
    decks.set(cat, shuffle(SUBTOPICS[cat]));
  }
  decks.set('Local', shuffle(LOCAL_SUBTOPICS));
  return { decks, headlineCursor: 0 };
}

function drawAngle(cat: Category, config: GameConfig, state: SubtopicDecks, headlines: string[]): string {
  if (cat === 'Current Events') {
    if (headlines.length) {
      const h = headlines[state.headlineCursor % headlines.length];
      state.headlineCursor++;
      return `Use THIS specific news headline: ${h}`;
    }
    return 'Notable global news, science, culture, or sports milestone from the 2020s';
  }
  if (cat === 'Local') {
    let deck = state.decks.get('Local');
    if (!deck || !deck.length) {
      deck = shuffle(LOCAL_SUBTOPICS);
      state.decks.set('Local', deck);
    }
    const loc = config.localLocation;
    const place = loc?.label || 'the local area';
    const region = loc?.region || loc?.country || place;
    return deck.pop()!.replaceAll('{place}', place).replaceAll('{region}', region);
  }
  let deck = state.decks.get(cat);
  if (!deck || !deck.length) {
    deck = shuffle(SUBTOPICS[cat]);
    state.decks.set(cat, deck);
  }
  return deck.pop()!;
}

function buildRoundPlan(config: GameConfig, state: SubtopicDecks, headlines: string[]): SlotSpec[] {
  // Shuffle category & difficulty order for every round so consecutive games never follow the same sequence.
  const cats = shuffle(config.categories);
  const diffs = shuffle(config.difficulties);
  const slots: SlotSpec[] = [];

  for (let i = 0; i < config.questionsPerRound; i++) {
    const category = cats[i % cats.length];
    const difficulty = diffs[(i + Math.floor(i / cats.length)) % diffs.length];
    const angle = drawAngle(category, config, state, headlines);
    slots.push({ category, difficulty, angle });
  }
  return shuffle(slots);
}

const GEN_SYSTEM_PROMPT = `You are a creative pub-trivia writer creating fresh, surprising, accurate, family-friendly trivia questions for a live multiplayer game where players type short free-text answers.

Rules:
- Every question must have a clear, indisputable, concise factual answer (ideally 1 to 4 words: a name, place, title, term, or year).
- NEVER write multiple-choice questions or say "Which of the following".
- STRICTLY follow the specific Focus / Angle assigned to each numbered slot! Do NOT fall back to generic textbook cliches (avoid overused defaults like George Washington, the Sahara Desert, Photosynthesis, or Mitochondria unless explicitly asked).
- Match the requested difficulty for every numbered slot:
  - Easy: widely known pop knowledge, recognizable figures, landmarks, or everyday facts (still fresh and interesting!).
  - Normal: engaging pub-trivia level requiring genuine knowledge without being overly obscure.
  - Hard: challenging, specific facts for trivia buffs, still fair and verifiable.
- For "Current Events" slots, base the question strictly on the specific live news headline given in that slot's Focus. Give enough context so players can answer cleanly.
- For "Local" slots, write accurate, verifiable trivia specifically about the city, area, or state/region named in that slot's Focus (widely documented facts — never invent local facts).
- Provide 1 to 4 alternate acceptable spellings/abbreviations/short forms in "accepted".
- Provide a brief 1-sentence "notes" string with judging guidance.
- Keep every question distinct in topic and answer, and NEVER repeat anything in the "Do NOT repeat" list.
- Output ONLY a single JSON object of the form {"questions":[...]} with no markdown fences or extra text.`;

interface RawGenItem {
  category?: unknown;
  difficulty?: unknown;
  prompt?: unknown;
  answer?: unknown;
  accepted?: unknown;
  notes?: unknown;
}

function extractAiPayload(res: unknown): unknown {
  const obj = res as {
    response?: unknown;
    choices?: { message?: { content?: unknown } }[];
  };
  let raw = obj?.response ?? obj?.choices?.[0]?.message?.content;
  if (typeof raw === 'string') {
    const stripped = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
    const m = stripped.match(/\{[\s\S]*\}/);
    raw = m ? JSON.parse(m[0]) : undefined;
  }
  return raw;
}

async function callAiForRound(
  env: Env,
  config: GameConfig,
  slots: SlotSpec[],
  roundNum: number,
  totalRounds: number,
  avoidList: string[],
  useStrictSchema: boolean,
): Promise<GeneratedQuestion[]> {
  const slotLines = slots
    .map((s, i) => `${i + 1}. Category: ${s.category} | Difficulty: ${s.difficulty} | Focus: ${s.angle}`)
    .join('\n');

  const avoidSection = avoidList.length
    ? `\n\nDo NOT repeat, reuse, or closely paraphrase ANY of these recently asked questions or answers:\n${avoidList
        .slice(-60)
        .map((p) => `- ${p}`)
        .join('\n')}`
    : '';

  const salt = crypto.randomUUID().slice(0, 8);
  const userPrompt = `Game variation seed: ${salt}
Write exactly ${slots.length} original trivia questions for Round ${roundNum} of ${totalRounds} following these exact slots in order (do NOT skip or reorder any slot):
${slotLines}${avoidSection}

Keep every "answer" concise and direct (1 to 5 words only — never explanations or self-corrections).
Return a JSON object {"questions":[...]} containing exactly ${slots.length} objects, each with string fields "category", "difficulty", "prompt", "answer", "notes" and string-array field "accepted".`;

  const input: Record<string, unknown> = {
    messages: [
      { role: 'system', content: GEN_SYSTEM_PROMPT },
      { role: 'user', content: userPrompt },
    ],
    temperature: 0.72,
    max_tokens: Math.min(3800, 500 + slots.length * 290),
  };

  if (useStrictSchema) {
    input.response_format = {
      type: 'json_schema',
      json_schema: {
        type: 'object',
        properties: {
          questions: {
            type: 'array',
            minItems: slots.length,
            maxItems: slots.length,
            items: {
              type: 'object',
              properties: {
                category: { type: 'string' },
                difficulty: { type: 'string' },
                prompt: { type: 'string' },
                answer: { type: 'string' },
                accepted: { type: 'array', items: { type: 'string' } },
                notes: { type: 'string' },
              },
              required: ['category', 'difficulty', 'prompt', 'answer', 'accepted', 'notes'],
            },
          },
        },
        required: ['questions'],
      },
    };
  } else {
    input.response_format = { type: 'json_object' };
  }

  const run = (env.AI as unknown as { run: (m: string, i: unknown) => Promise<unknown> }).run(env.AI_MODEL, input);
  const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error('AI generation timed out')), GEN_TIMEOUT_MS));
  const res = await Promise.race([run, timeout]);
  const parsed = extractAiPayload(res);

  const rawList = (parsed as { questions?: RawGenItem[] })?.questions;
  if (!Array.isArray(rawList) || !rawList.length) {
    throw new Error(`AI returned an unexpected format: ${JSON.stringify(res).slice(0, 350)}`);
  }

  const out: GeneratedQuestion[] = [];
  for (let i = 0; i < slots.length && i < rawList.length; i++) {
    const item = rawList[i] ?? {};
    const prompt = String(item.prompt ?? '')
      .replace(/^\d+[\).\s-]+/, '')
      .replace(/\s+/g, ' ')
      .trim();
    const answer = String(item.answer ?? '').replace(/\s+/g, ' ').trim();
    if (!prompt || !answer) continue;

    const accepted = Array.isArray(item.accepted)
      ? item.accepted.map((a) => String(a ?? '').trim()).filter(Boolean).slice(0, 8)
      : [];
    const notes = String(item.notes ?? '').replace(/\s+/g, ' ').trim().slice(0, 220);

    const rawCat = String(item.category ?? '').trim();
    const category = config.categories.find((c) => c.toLowerCase() === rawCat.toLowerCase()) ?? slots[i].category;
    const rawDiff = String(item.difficulty ?? '').trim();
    const difficulty = config.difficulties.find((d) => d.toLowerCase() === rawDiff.toLowerCase()) ?? slots[i].difficulty;

    out.push({
      id: 0, // assigned by caller
      round: roundNum,
      category,
      difficulty,
      prompt,
      answer,
      accepted,
      notes,
    });
  }

  const minAcceptable = useStrictSchema ? slots.length : Math.min(slots.length, 3);
  if (out.length < minAcceptable) {
    throw new Error(`AI returned ${out.length} of ${slots.length} trivia questions.`);
  }

  return out;
}

/** Generate one round of trivia questions, trying strict json_schema first (exact count) with json_object fallback. */
export async function generateRoundQuestions(
  env: Env,
  config: GameConfig,
  roundNum: number,
  startId: number,
  avoidList: string[],
  headlines: string[],
  decks: SubtopicDecks,
): Promise<GeneratedQuestion[]> {
  const slots = buildRoundPlan(config, decks, headlines);
  let lastErr: unknown;

  for (const useStrictSchema of [true, false]) {
    try {
      const qs = await callAiForRound(env, config, slots, roundNum, config.rounds, avoidList, useStrictSchema);
      return qs.map((q, idx) => ({ ...q, id: startId + idx }));
    } catch (err) {
      lastErr = err;
      if (useStrictSchema) {
        console.warn(`Round ${roundNum} strict schema retry:`, err instanceof Error ? err.message : err);
      } else {
        console.error(`Round ${roundNum} generation failed:`, err);
      }
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Failed to generate trivia questions.');
}
