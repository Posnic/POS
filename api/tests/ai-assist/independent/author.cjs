'use strict';

if (process.env.ASSIST_LIVE_TRIAL !== 'yes') {
  throw new Error(
    'Paid trial disabled. Set ASSIST_LIVE_TRIAL=yes only for an authorized synthetic run.'
  );
}

const fs = require('node:fs'),
  crypto = require('node:crypto'),
  path = require('node:path');
const provider = require('../../../src/services/bedrock-provider');
const client = require('./trial-budget.cjs').trialClient(provider);
const model = client ? provider.DEFAULT_MODEL : 'qwen.qwen3-235b-a22b-2507-v1:0';
const tasks = fs.readFileSync(path.join(__dirname, 'objectives.txt'), 'utf8').trim().split(/\r?\n/);
const dir = process.env.ASSIST_TRIAL_DIR;
const hash = (x) => crypto.createHash('sha256').update(x).digest('hex');
const system =
  'Write synthetic point of sale training-dialogue inputs. Given business goals, write four different short user utterances per goal. Preserve exact facts and scope, including names, numbers and dates. First a natural concise English question, second casual English phone dictation with a hesitation or self correction, third natural Hindi with some English retail terminology, fourth Tamil with some English retail terminology. Do not translate product names or identifiers. Vary wording, idioms and order, avoid literal translations. No answers or commentary. Output only JSON as an array of four-string arrays in the input order.';
function normalize(question) {
  return question
    .toLowerCase()
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N}]/gu, '');
}
async function generate() {
  if (!dir || tasks.length !== 75)
    throw Error('Supply an isolated trial directory and 75 objectives');
  fs.mkdirSync(dir, { recursive: true });
  const corpus = [],
    seen = new Set();
  for (let i = 0; i < tasks.length; i += 5) {
    // Keep a rejected duplicate batch as evidence. Retry once before sealing,
    // without reading the answers or changing any accepted question.
    let file = path.join(dir, 'source-' + i + '.json');
    let instruction = system;
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt) {
        file = path.join(dir, 'source-' + i + '-distinct.json');
        instruction +=
          ' Every question must be unique. Use Devanagari for Hindi and Tamil script for Tamil, including requests with numbers.';
      }
      const prompt = JSON.stringify(tasks.slice(i, i + 5).map((x) => x.split('|')[1]));
      if (!fs.existsSync(file)) {
        const result = await provider.ask(
          { model, system: instruction, prompt, maxOutputTokens: 3000 },
          client
        );
        fs.writeFileSync(file, JSON.stringify({ model, prompt, system: instruction, ...result }), {
          flag: 'wx',
        });
      }
      const raw = fs.readFileSync(file, 'utf8'),
        result = JSON.parse(raw);
      if (result.prompt !== prompt || result.system !== instruction || result.model !== model)
        throw Error('Author inputs changed');
      const rows = JSON.parse(
        result.text.slice(result.text.indexOf('['), result.text.lastIndexOf(']') + 1)
      );
      if (rows.length !== 5) throw Error('Missing responses ' + i);
      const keys = rows.flat().map(normalize);
      if (
        !attempt &&
        client &&
        (new Set(keys).size !== keys.length || keys.some((key) => seen.has(key)))
      )
        continue;
      rows.forEach((row, j) => {
        if (row.length !== 4) throw Error('Missing styles ' + i);
        row.forEach((question, k) => {
          const key = normalize(question);
          if (!key || seen.has(key) || question.length > 500)
            throw Error('Duplicate or invalid question ' + i);
          seen.add(key);
          const [expected, objective] = tasks[i + j].split('|');
          corpus.push({
            id: 'B' + String(corpus.length + 1).padStart(3, '0'),
            family: i + j + 1,
            style: ['English', 'Dictated text', 'Hindi mix', 'Tamil mix'][k],
            objective,
            expected,
            question,
            source: hash(raw),
          });
        });
      });
      console.log(i + 5, 'objectives', corpus.length, 'unique inputs');
      break;
    }
  }
  const seal = {
    model,
    author: hash(fs.readFileSync(__filename)),
    objectives: hash(tasks.join('\n')),
  };
  for (const [name, rows] of [
    ['evaluation', corpus.slice(0, 200)],
    ['holdout', corpus.slice(200)],
  ]) {
    const data = JSON.stringify(rows, null, 2);
    fs.writeFileSync(path.join(dir, name + '.json'), data, { flag: 'wx' });
    seal[name] = hash(data);
  }
  fs.writeFileSync(path.join(dir, 'seal.json'), JSON.stringify({ ...seal, created: new Date() }), {
    flag: 'wx',
  });
}
generate()
  .catch((e) => {
    console.error(e.name, e.message.slice(0, 90));
    process.exitCode = 1;
  })
  .finally(() => client?.destroy());
