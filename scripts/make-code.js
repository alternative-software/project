// Промокоды на генерации — прямо в базу, без запросов к серверу.
//   npm run code -- <генераций> [сколько кодов] [активаций на код]
//   npm run code -- 100 10      → 10 одноразовых кодов по 100 генераций
//   npm run code -- 20 1 500    → один код на 20 генераций, его могут активировать 500 человек (для розыгрыша)
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from '../server/db.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const [credits = '50', count = '1', uses = '1'] = process.argv.slice(2);

function num(value, name, max) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > max) {
    console.error(`«${name}» должно быть целым числом от 1 до ${max}, а пришло: ${value}`);
    process.exit(1);
  }
  return n;
}

const opts = {
  credits: num(credits, 'генераций', 100000),
  count: num(count, 'сколько кодов', 500),
  uses: num(uses, 'активаций на код', 100000),
};
const store = new Store(process.env.DATA_DIR || path.join(root, 'data'));
const codes = store.createCodes(opts);
console.log(`\nГотово: ${codes.length} шт. по ${opts.credits} генераций, активаций на код: ${opts.uses}\n`);
console.log(codes.join('\n') + '\n');
