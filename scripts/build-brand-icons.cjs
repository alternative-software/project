// Добавляет в server/icons.json логотипы соцсетей из simple-icons (CC0) под именами brand-*.
// Запуск: node scripts/build-brand-icons.cjs <путь к node_modules/simple-icons>
const fs = require('node:fs');
const path = require('node:path');
const dir = process.argv[2];
const si = require(path.resolve(dir));
const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
const pick = {
  telegram: 'siTelegram', vk: 'siVk', whatsapp: 'siWhatsapp', instagram: 'siInstagram', youtube: 'siYoutube',
  tiktok: 'siTiktok', discord: 'siDiscord', twitch: 'siTwitch', github: 'siGithub', behance: 'siBehance',
  dribbble: 'siDribbble', pinterest: 'siPinterest', x: 'siX', facebook: 'siFacebook', viber: 'siViber',
  odnoklassniki: 'siOdnoklassniki', threads: 'siThreads', steam: 'siSteam', roblox: 'siRoblox', spotify: 'siSpotify',
  figma: 'siFigma', notion: 'siNotion', boosty: 'siBoosty', patreon: 'siPatreon',
};
const target = path.join(__dirname, '../server/icons.json');
const data = JSON.parse(fs.readFileSync(target, 'utf8'));
data.brands = {};
for (const [name, key] of Object.entries(pick)) {
  if (!si[key]) throw new Error('нет иконки ' + key);
  data.brands[name] = si[key].path;
}
data.brandsLicense = `CC0, simple-icons ${pkg.version}`;
fs.writeFileSync(target, JSON.stringify(data));
console.log('brands:', Object.keys(data.brands).length);
