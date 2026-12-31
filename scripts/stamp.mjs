// Put a version in the address of every script and style, so that browsers do not mix an old
// release from their cache with a new one. The workflow runs this on its own copy.
//   node scripts/stamp.mjs VERSION [folder]
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const [version, dir = 'site'] = process.argv.slice(2);
if (!/^\w+$/.test(version || '')) throw new Error('A version is needed');
let n = 0;
for (const f of ['', 'lib'].flatMap((d) => readdirSync(join(dir, d)).filter((x) => /\.(js|html)$/.test(x)).map((x) => join(dir, d, x)))) {
  const old = readFileSync(f, 'utf8');
  const now = old.replace(/(['"])((?:\.{1,2}\/)?(?:lib\/)?[\w-]+\.(?:js|css))\1/g, (_, q, p) => { n++; return `${q}${p}?v=${version}${q}`; });
  if (now !== old) writeFileSync(f, now);
}
console.log(`${n} addresses now carry ${version}`);
