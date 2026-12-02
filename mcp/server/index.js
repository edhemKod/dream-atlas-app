#!/usr/bin/env node
// Dream Atlas MCP server: Claude's only way to read and write the dream database.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import * as z from 'zod';
import { homedir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { appendFileSync, mkdirSync } from 'node:fs';
import { Store, UserError } from './store.js';
import { loadDriver } from './sqlite.js';

const here = dirname(fileURLToPath(import.meta.url));
// DREAM_ATLAS_DB = full file path (tests); DREAM_ATLAS_DIR = data folder from the extension settings.
const usable = v => v && v.trim() && !v.includes('${') ? v.trim() : null;
const dbPath = resolve(usable(process.env.DREAM_ATLAS_DB)
  ?? join(usable(process.env.DREAM_ATLAS_DIR) ?? join(homedir(), 'DreamAtlas'), 'dream-atlas.db'));
const logPath = join(dirname(dbPath), 'dream-atlas-server.log');

// Everything important goes to stderr (Claude's MCP log) and to a log file next to the database.
const log = (...parts) => {
  const line = `${new Date().toISOString()} ${parts.map(p => (p instanceof Error ? p.stack : String(p))).join(' ')}`;
  console.error(line);
  try { mkdirSync(dirname(logPath), { recursive: true }); appendFileSync(logPath, line + '\n'); } catch { /* ignore */ }
};
process.on('uncaughtException', e => { log('Uncaught exception:', e); });
process.on('unhandledRejection', e => { log('Unhandled rejection:', e); });

log(`Starting Dream Atlas MCP server 0.6.1 on Node ${process.version} (${process.platform}), database ${dbPath}`);
let store = null, startupError = null;
try {
  const driver = await loadDriver();
  store = new Store(dbPath, join(here, '..', 'db'), driver);
  log(`Database ready (driver: ${driver.name}${store.created ? ', created now' : `, ${store.vocabAdded} vocabulary terms added`})`);
} catch (e) {
  startupError = e;
  log('Startup failed:', e);
}

const server = new McpServer({ name: 'dream-atlas', version: '0.6.1' });

const reply = fn => async args => {
  if (!store) {
    return { isError: true, content: [{ type: 'text', text:
      `Dream Atlas could not open its database: ${startupError?.message}. Details are in ${logPath}.` }] };
  }
  try {
    const result = fn(args);
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 1) }] };
  } catch (e) {
    const msg = e instanceof UserError ? e.message : `Database error: ${e.message}`;
    return { isError: true, content: [{ type: 'text', text: msg }] };
  }
};

// ---- shared schemas ---------------------------------------------------------

const by = z.enum(['me', 'claude']).optional()
  .describe("'me' when the user said it or corrected it themselves; 'claude' (default) when you chose it");
const depth = z.enum(['surface', 'high', 'underground']);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe('YYYY-MM-DD');
const confirmed = z.literal(true).describe('Set to true only after the user has seen the summary and confirmed it in chat');

const location = z.object({
  depth: depth.optional().describe('Default surface'),
  quadrant: z.enum(['NW', 'NE', 'SE', 'SW', 'C']).optional()
    .describe('Rough direction from the birth house; C = at or right around it. Enough on its own for a quick morning log'),
  region: z.string().optional().describe('Exact name of an existing region (find_places)'),
  place: z.string().optional().describe('Exact name of an existing place (find_places)'),
  floor: z.number().int().min(-10).max(10).optional()
    .describe('Inside the place: 0 ground floor, 1..10 up, -1..-10 down (basements). A floor that is not on the map yet is added. Ask the user which floor if a building comes up and it matters'),
  floor_name: z.string().optional().describe("Name of that floor, e.g. 'Basement', 'Attic'. On its own it picks an existing floor by name"),
  cell: z.object({ x: z.number().int().min(0).max(399), y: z.number().int().min(0).max(399) }).optional(),
  note: z.string().optional().describe("Rough hints for placing it later: 'far, past the river', 'near the station'"),
  primary: z.boolean().optional(),
  by,
});
const tag = z.object({
  list: z.enum(['theme', 'motif', 'feeling', 'hvdc_setting_location', 'hvdc_setting_familiarity',
    'hvdc_activity', 'hvdc_striving', 'hvdc_emotion', 'hvdc_object']),
  value: z.string().describe('Term code or label from that list'),
  note: z.string().optional(),
  by,
});
const tagRef = z.object({ list: z.string(), value: z.string() });
const triplet = z.object({
  area: z.string().describe('life_area term'),
  quality: z.string().describe('quality term'),
  feeling: z.string().describe('feeling term'),
  by,
});
const character = z.object({
  label: z.string().optional().describe("How the user refers to them: 'the conductor', 'my grandmother'"),
  identity: z.string().describe('hvdc_character_identity term, e.g. Mother, Known personally, Stranger, Occupational, Animal, Creature'),
  person: z.string().optional().describe('Name of a recurring known person; created if new'),
  gender: z.enum(['M', 'F', 'I', 'J']).optional().describe('M, F, I indefinite, J joint group'),
  age: z.enum(['A', 'T', 'C', 'B']).optional().describe('Adult (default), Teen, Child, Baby'),
  group: z.boolean().optional(),
  dead: z.boolean().optional(),
  imaginary: z.boolean().optional(),
  metamorphosis: z.string().optional(),
  by,
});
const interaction = z.object({
  type: z.string().describe('Aggression, Friendliness or Sexuality'),
  role: z.enum(['initiator', 'recipient', 'mutual', 'witness']).describe("The dreamer's role"),
  with: z.string().optional().describe('Label of a character in this dream'),
  note: z.string().optional(),
  by,
});
const placeChange = z.object({
  place: z.string().describe('Existing place name'),
  depth: depth.optional(),
  description: z.string().describe("How it looked this time: 'water instead of machines'"),
  is_change: z.boolean().optional().describe('Default true: it differed from before'),
});
const dreamFields = {
  dreamed_on: z.string().regex(/^\d{4}(-\d{2}(-\d{2})?)?$/).optional().describe(
    'The morning the user woke up (YYYY-MM-DD). For an old remembered dream: YYYY-MM with date_precision month, YYYY with year, or leave it out with era'),
  date_precision: z.enum(['day', 'month', 'year', 'era']).optional().describe(
    "How exactly the date is known. Default day. Old dreams: month, year, or era (a life period from list_life_events)"),
  era: z.union([z.number().int(), z.string()]).optional().describe('With date_precision era: the life period, as a life event id or title'),
  date_note: z.string().optional().describe("The user's own words about when it was: 'the summer before school', 'around age 7'"),
  recurring: z.enum(['few', 'often', 'years']).optional().describe('A recurring dream: few (a few times), often, years (kept coming back for years)'),
  logged_later: z.boolean().optional().describe('Written down long after it was dreamed. Defaults to true when date_precision is not day'),
  after: z.number().int().positive().optional().describe('Old dream: it happened after this dream (number) in the same period. Ask the user by dream titles, never by numbers'),
  before: z.number().int().positive().optional().describe('Old dream: it happened before this dream (number) in the same period'),
  position: z.enum(['first', 'last']).optional().describe('Old dream: the earliest or latest one remembered in its period'),
  woke_at: z.string().regex(/^\d{2}:\d{2}(:\d{2})?$/).optional().describe('HH:MM'),
  title: z.string().min(1).describe('Short title in the user\'s words'),
  raw_text: z.string().min(1).describe("The user's own telling of the dream, word for word. Never rewrite or tidy it"),
  summary: z.string().optional(),
  dream_type: z.enum(['loop', 'chat', 'vivid', 'transparent']).optional(),
  lucidity: z.enum(['none', 'flicker', 'sustained', 'control']).optional(),
  mood: z.enum(['positive', 'neutral', 'negative']).optional(),
  vividness: z.number().int().min(1).max(5).optional(),
  recall: z.number().int().min(1).max(5).optional(),
  last_of_night: z.boolean().optional(),
  associations: z.string().optional().describe('Waking associations and thoughts the user mentioned'),
};
const readOnly = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
const writes = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };

// ---- tools --------------------------------------------------------------------

server.registerTool('status', {
  title: 'Dream Atlas status',
  description: 'Database location, counts, dreams waiting to be placed, proposed terms and warnings. Call this first in a session.',
  inputSchema: {},
  annotations: readOnly,
}, reply(() => store.status()));

server.registerTool('list_vocabulary', {
  title: 'List vocabulary',
  description: 'Without a list: all vocabulary lists with descriptions and sources. With a list: its active terms (and proposed ones if asked). Use before tagging so every tag comes from the vocabulary.',
  inputSchema: { list: z.string().optional(), include_proposed: z.boolean().optional() },
  annotations: readOnly,
}, reply(a => store.listVocabulary(a)));

server.registerTool('find_places', {
  title: 'Find places and regions',
  description: 'Search the map by name. Returns regions and places with depth, quadrant, doors, floors (storeys up and basements down, for buildings that have them) and linked places (the same place shown in another spot, or a dream tunnel to another place, possibly from a given floor). Use it to match what the user says to existing map names.',
  inputSchema: { query: z.string().optional(), depth: depth.optional() },
  annotations: readOnly,
}, reply(a => store.findPlaces(a)));

server.registerTool('log_dream', {
  title: 'Log a dream',
  description: 'Write a new dream with all its structured parts in one go. Only call after the user confirmed the summary. A quadrant alone is a valid location for a quick morning log. Old remembered dreams: set date_precision (month, year or era) and recurring if it came back; logged_later is set for you. Everything you chose gets by=claude unless the user said it.',
  inputSchema: {
    ...dreamFields,
    locations: z.array(location).optional(),
    tags: z.array(tag).optional().describe('Themes, motifs, feelings and HVdC settings, activities, emotions, objects, striving'),
    triplets: z.array(triplet).optional().describe('life area - quality - feeling'),
    characters: z.array(character).optional(),
    interactions: z.array(interaction).optional(),
    place_changes: z.array(placeChange).optional(),
    allow_duplicate: z.boolean().optional(),
    user_confirmed: confirmed,
  },
  annotations: writes,
}, reply(a => store.logDream(a)));

server.registerTool('get_dream', {
  title: 'Get a dream',
  description: 'Everything stored for one dream, by its number.',
  inputSchema: { number: z.number().int().positive() },
  annotations: readOnly,
}, reply(a => store.getDream(a.number)));

server.registerTool('update_dream', {
  title: 'Update a dream',
  description: 'Change fields, add or remove tags and triplets, add locations, characters, interactions or place changes. Use mark_mine for tags the user confirmed or corrected. Never change raw_text unless the user asks.',
  inputSchema: {
    number: z.number().int().positive(),
    set: z.object(Object.fromEntries(Object.entries(dreamFields).map(([k, v]) => [k, v.optional()]))).partial().optional(),
    add_tags: z.array(tag).optional(),
    remove_tags: z.array(tagRef).optional(),
    mark_mine: z.array(tagRef).optional(),
    add_triplets: z.array(triplet).optional(),
    remove_triplet_ids: z.array(z.number().int()).optional(),
    add_locations: z.array(location).optional(),
    add_characters: z.array(character).optional(),
    add_interactions: z.array(interaction).optional(),
    add_place_changes: z.array(placeChange).optional(),
    user_confirmed: confirmed,
  },
  annotations: writes,
}, reply(a => store.updateDream(a)));

server.registerTool('list_to_place', {
  title: 'Dreams waiting to be placed',
  description: 'Locations logged with only a quadrant, newest first, with their location ids and notes.',
  inputSchema: {},
  annotations: readOnly,
}, reply(() => store.listToPlace()));

server.registerTool('place_dream_location', {
  title: 'Place a dream location',
  description: 'Give a rough location an exact position: an existing region, place or cell. The morning quadrant is kept, and a mismatch is reported.',
  inputSchema: {
    location_id: z.number().int().positive(),
    region: z.string().optional(),
    place: z.string().optional(),
    floor: z.number().int().min(-10).max(10).optional().describe('Floor inside the place: 0 ground, 1..10 up, -1..-10 down'),
    floor_name: z.string().optional(),
    cell: z.object({ x: z.number().int().min(0).max(399), y: z.number().int().min(0).max(399) }).optional(),
    depth: depth.optional(),
    user_confirmed: confirmed,
  },
  annotations: writes,
}, reply(a => store.placeLocation(a)));

server.registerTool('recent_dreams', {
  title: 'Recent dreams',
  description: 'Latest dreams with mood, type, lucidity, themes and where they happened. Optional date range.',
  inputSchema: { limit: z.number().int().min(1).max(100).optional(), from: date.optional(), to: date.optional() },
  annotations: readOnly,
}, reply(a => store.recentDreams(a)));

server.registerTool('period_dreams', {
  title: 'Old dreams in a period, in order',
  description: "The old dreams that share a life period (or year/month) with a dream, earliest first as far as the order is known (period_seq null = order unknown, listed last). Use it to ask the user 'before or after the <title> dream?' by titles, narrowing down until the place is clear, then set after/before with update_dream.",
  inputSchema: { of: z.union([z.number().int(), z.string()]).describe('A dream number, or a life period title') },
  annotations: readOnly,
}, reply(({ of }) => store.periodDreams(of)));

server.registerTool('log_night', {
  title: 'Morning check-in',
  description: "Record how many dreams the user remembered after a night, including none, so recall can be followed over time, and optionally the evening before (bedtime, dinner, tea, a herb or stone under the pillow, meditation, alcohol, caffeine, screens). Dreams logged for that morning count on their own; use this when they say how many they remembered, that they remembered nothing, or how they slept. Returns the night and recall stats for the last 7 and 30 nights.",
  inputSchema: {
    morning: date.describe('The morning the user woke up'),
    recalled: z.number().int().min(0).max(50).describe('Dreams remembered, whole or partly (0 = nothing)'),
    fragments: z.number().int().min(0).max(50).optional().describe('Of those, how many only as a fragment, image or feeling'),
    sleep_quality: z.number().int().min(1).max(5).optional().describe('1 bad ... 5 great'),
    hours: z.number().min(0).max(24).optional().describe('Hours slept'),
    intention: z.boolean().optional().describe('Set the intention to remember before sleep'),
    note: z.string().optional(),
    bedtime: z.string().optional().describe('When they went to bed, HH:MM (00:30 = after midnight)'),
    habits: z.array(z.object({
      habit: z.string().describe('dinner, tea, pillow_herb, pillow_stone, meditation, alcohol, caffeine (after 2 pm), screens (last hour)'),
      item: z.string().optional().describe('The kind, from the list the habit uses: dinner -> meal (light, heavy, spicy...), tea -> tea (chamomile, mugwort, valerian...), pillow_herb -> pillow_herb, pillow_stone -> stone (amethyst, moonstone...)'),
      at: z.string().optional().describe('Time the evening before, HH:MM'),
      minutes: z.number().int().min(0).max(600).optional().describe('Meditation: how long'),
      note: z.string().optional().describe("In the user's words, e.g. what they ate"),
    })).optional().describe("The evening before. Pass it only when the user told you about the evening: the list replaces what was stored, and an empty list means 'nothing special' (still counts in the comparison). Leave it out to keep what is stored."),
    user_confirmed: confirmed,
  },
  annotations: writes,
}, reply(a => ({ night: store.saveNight(a), stats: store.recallStats() })));

server.registerTool('log_evening', {
  title: 'Log the evening',
  description: "Record the evening before a night, on its own: bedtime and habits (dinner, tea, a herb or stone under the pillow, meditation, alcohol, caffeine, screens). Use it in the evening, or later when only the evening is being told. It belongs to the night ending the next morning; recall still comes from the morning check-in (log_night). The list replaces what was stored for that evening; an empty list means 'nothing special'.",
  inputSchema: {
    evening: date.describe('The date of the evening (the night ends the next morning)'),
    bedtime: z.string().optional().describe('When they went (or plan to go) to bed, HH:MM'),
    habits: z.array(z.object({
      habit: z.string().describe('dinner, tea, pillow_herb, pillow_stone, meditation, alcohol, caffeine (after 2 pm), screens (last hour)'),
      item: z.string().optional().describe('dinner -> meal, tea -> tea, pillow_herb -> pillow_herb, pillow_stone -> stone'),
      at: z.string().optional().describe('HH:MM'),
      minutes: z.number().int().min(0).max(600).optional(),
      note: z.string().optional(),
    })).describe("What they did that evening; [] = nothing special"),
    user_confirmed: confirmed,
  },
  annotations: writes,
}, reply(a => store.saveEvening(a)));

server.registerTool('habit_stats', {
  title: 'Evening habits compared',
  description: 'Nights with the evening filled in, compared with and without each habit (and each kind: mugwort tea, an amethyst), by bedtime and by how long before bed dinner was: dreams per night, nights with recall, lucid share, nightmares, mood and top themes. Groups under 10 nights are marked not enough; say so, and never present a difference as proof.',
  inputSchema: { from: date.optional(), to: date.optional() },
  annotations: readOnly,
}, reply(a => store.habitStats(a)));

server.registerTool('recall_stats', {
  title: 'Dream recall over time',
  description: 'How well the user has been remembering dreams: last 7 and 30 nights (dreams per night, share of nights with any recall), best night, check-in streak, and the recent nights.',
  inputSchema: { days: z.number().int().min(1).max(365).optional().describe('How many recent nights to list (default 14)') },
  annotations: readOnly,
}, reply(({ days = 14 }) => {
  const from = new Date(Date.now() - (days - 1) * 86400000).toISOString().slice(0, 10);
  return { ...store.recallStats(), nights: store.nights({ from }) };
}));

server.registerTool('list_people', {
  title: 'List recurring people',
  description: "People who come back in the user's dreams, with relation, how many dreams they're in and the user's own notes. Use the exact name as a character's `person` when logging, so the dream joins theirs.",
  inputSchema: {},
  annotations: readOnly,
}, reply(() => store.peopleList()));

server.registerTool('list_life_events', {
  title: 'List life periods and events',
  description: 'Life events and periods with their dates and how many dreams fall in each. Use it to pick the era for an old remembered dream.',
  inputSchema: {},
  annotations: readOnly,
}, reply(() => store.lifeEventsList()));

server.registerTool('add_life_event', {
  title: 'Add a life event',
  description: 'Log something from waking life with a date range and triplets (area - quality - feeling). Returns the dreams that fall in that range.',
  inputSchema: {
    kind: z.enum(['period', 'event', 'change']).optional(),
    starts_on: date,
    ends_on: date.optional(),
    title: z.string().min(1),
    note: z.string().optional(),
    triplets: z.array(triplet).optional(),
    user_confirmed: confirmed,
  },
  annotations: writes,
}, reply(a => store.addLifeEvent(a)));

server.registerTool('update_life_event', {
  title: 'Edit a life event',
  description: 'Change a life event or period: title, kind, dates, note, and add or remove triplets. Find it by id or exact title (list_life_events). Never deletes the event.',
  inputSchema: {
    event: z.union([z.number().int(), z.string()]).describe('Life event id or exact title'),
    set: z.object({
      kind: z.enum(['period', 'event', 'change']).optional(), starts_on: date.optional(), ends_on: date.optional(),
      title: z.string().min(1).optional(), note: z.string().optional(),
    }).optional(),
    add_triplets: z.array(triplet).optional(),
    remove_triplets: z.array(z.object({ area: z.string(), quality: z.string(), feeling: z.string() })).optional()
      .describe('Triplets to take off this event, by area, quality and feeling (codes or labels)'),
    user_confirmed: confirmed,
  },
  annotations: writes,
}, reply(a => store.updateLifeEvent(a)));

server.registerTool('propose_term', {
  title: 'Propose a vocabulary term',
  description: 'Suggest a new term for an open list (themes, motifs, feelings, life areas, qualities, place kinds). It stays proposed and unusable until the user approves it.',
  inputSchema: {
    list: z.string(), label: z.string().min(1), code: z.string().optional(),
    parent: z.string().optional().describe('For feelings: the core feeling it belongs under'),
    description: z.string().optional(),
  },
  annotations: writes,
}, reply(a => store.proposeTerm(a)));

server.registerTool('approve_term', {
  title: 'Approve a proposed term',
  description: 'Activate a proposed term. Only when the user explicitly approved that exact term in chat.',
  inputSchema: { list: z.string(), value: z.string(), user_confirmed: confirmed },
  annotations: writes,
}, reply(a => store.approveTerm(a)));

server.registerTool('map_summary', {
  title: 'Map summary',
  description: 'With a region: its dream count, mood split, top themes, core feelings and the user\'s interpretation. Without: dreams per quadrant (works before anything is placed exactly).',
  inputSchema: { region: z.string().optional(), depth: depth.optional() },
  annotations: readOnly,
}, reply(a => store.mapSummary(a)));

const transport = new StdioServerTransport();
await server.connect(transport);
log('Connected and ready.');
