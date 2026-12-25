import { cleanRichText } from '../../utils/richText';
import { createAdmin, createSystem, listItemId, send, spellcasting, TestSystem, TestUser } from '../helpers';

/** Prompt 2: rich text cleaned on every save */

const EVIL = '<p>ok</p><script>alert(1)</script><img src="x" onerror="alert(1)"><a href="javascript:alert(1)">bad</a>';
const CLEANED = '<p>ok</p><img src="x"><a>bad</a>';
// One sample of each format the editor produces
const FORMATS = [
  '<h1 class="tiptap-heading">H1</h1><h2 class="tiptap-heading" style="text-align: center;">H2</h2>',
  '<p style="text-align: justify;"><strong>b</strong> <em>i</em> <u>u</u> <s>s</s> <code>c</code><br>line</p>',
  '<hr><pre><code class="language-js">x</code></pre><blockquote class="tiptap-blockquote"><p>q</p></blockquote>',
  '<ul><li><p>one</p></li></ul><ol start="3"><li><p>three</p></li></ol>',
  '<p><a href="https://example.com" target="_blank" rel="noopener noreferrer">web</a> <a href="mailto:gm@example.com">mail</a> <a href="/x">rel</a></p>',
  '<img src="/public/img/media/a.png" alt="a" width="10" height="5" class="tiptap-image">'
].join('');

let admin: TestUser;
let system: TestSystem;
const at = (path: string) => `/systems/${system.slug}${path}`;

beforeAll(async () => {
  admin = await createAdmin();
  system = await createSystem(admin, 'Rich Text');
});

describe('the cleaner', () => {
  it('removes scripts, event handlers and javascript: links', () => {
    expect(cleanRichText(EVIL)).toBe(CLEANED);
  });

  it('keeps every editor format unchanged', () => {
    expect(cleanRichText(FORMATS)).toBe(FORMATS);
  });

  it('adds rel to new-tab links and drops data: images', () => {
    expect(cleanRichText('<a href="https://x.com" target="_blank">x</a>')).toBe(
      '<a href="https://x.com" target="_blank" rel="noopener noreferrer">x</a>'
    );
    expect(cleanRichText('<img src="data:image/png;base64,AA">')).toBe('<img>');
  });
});

describe('saving rich text', () => {
  it('cleans nested fields the old middleware missed', async () => {
    const race = (
      await send('post', at('/races'), admin, {
        name: 'Elf',
        introduction: FORMATS,
        lore: [{ title: 'History', body: EVIL, order: 0 }],
        lineages: [
          {
            name: 'Elven Lineage',
            description: EVIL,
            options: [
              { name: 'Drow', levels: [{ level: 1, text: 'Plain <b>text</b>' }] },
              { name: 'High Elf', levels: [{ level: 1, text: 'Light' }] }
            ]
          }
        ]
      })
    ).body.data;
    expect(race.introduction).toBe(FORMATS);
    expect(race.lore[0].body).toBe(CLEANED);
    expect(race.lineages[0].description).toBe(CLEANED);
    // Plain text stays as typed
    expect(race.lineages[0].options[0].levels[0].text).toBe('Plain <b>text</b>');

    await send('post', at('/roles'), admin, { name: 'Cleric', hitDie: 8 });
    const feature = (
      await send('post', at('/roles/cleric/features'), admin, {
        name: 'Channel',
        level: 2,
        description: EVIL,
        choices: [{ name: 'Channel', count: { type: 'fixed', value: 1 }, options: [{ name: 'Turn', description: EVIL }, { name: 'Spark' }] }]
      })
    ).body.data;
    expect(feature.description).toBe(CLEANED);
    expect(feature.choices[0].options[0].description).toBe(CLEANED);

    const sc = await spellcasting(system);
    const action = await listItemId(system, 'time-units', 'Action');
    const power = (
      await send('post', at('/powers'), admin, {
        powerSystem: sc.id,
        name: 'Bless',
        tier: 1,
        category: sc.categories[0].id,
        castingTime: { amount: 1, unit: action },
        range: { type: 'self' },
        duration: { type: 'instantaneous' },
        higherTiers: EVIL
      })
    ).body.data;
    expect(power.higherTiers).toBe(CLEANED);

    const track = (
      await send('post', at('/tracks'), admin, {
        name: 'Sanity',
        min: 0,
        max: 20,
        start: 20,
        direction: 'down-is-worse',
        thresholds: [{ name: 'Shaken', from: 0, to: 10, description: EVIL }]
      })
    ).body.data;
    expect(track.thresholds[0].description).toBe(CLEANED);

    const language = (await send('post', at('/languages'), admin, { name: 'Gutter Speak', description: EVIL })).body.data;
    expect(language.description).toBe(CLEANED);
  });

  it('refuses rich text that is not a string', async () => {
    await send('post', at('/traits'), admin, { name: 'Darkvision' });
    const res = await send('patch', at('/traits/darkvision'), admin, { description: { html: '<p>x</p>' } });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/rich text/);
  });
});
