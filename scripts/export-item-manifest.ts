import '@/lib/data/itemAliases.js';

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { Items } from 'oldschooljs';

const { default: itemIsTradeable } = await import('@/lib/util/itemIsTradeable.js');

const outPath = resolve(process.argv[2] ?? '../bot-dev-panel/data/manifests/osb-items.json');
mkdirSync(dirname(outPath), { recursive: true });

const manifest: Record<
	string,
	{
		id: number;
		name: string;
		price: number;
		tradeable: boolean;
		tradeable_on_ge: boolean;
	}
> = {};

for (const [id, item] of Items.entries()) {
	let tradeable = false;
	try {
		tradeable = Boolean(itemIsTradeable(id, true));
	} catch {
		tradeable = Boolean(item.tradeable);
	}
	manifest[String(id)] = {
		id,
		name: item.name,
		price: typeof item.price === 'number' ? item.price : 0,
		tradeable,
		tradeable_on_ge: Boolean(item.tradeable_on_ge)
	};
}

writeFileSync(outPath, JSON.stringify(manifest));
console.log(`Exported ${Object.keys(manifest).length} OSB items to ${outPath}`);
