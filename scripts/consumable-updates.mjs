const ID = "wfrp4e-temple-of-spite";
const PREFIX = "Compendium." + ID + ".gear.Item.";
const CATEGORY = "drugsPoisonsHerbsDraughts";

export async function refreshConsumables(items) {
    const sourceOf = item => item._stats?.compendiumSource ?? item.getFlag("core", "sourceId");
    const candidates = items.filter(item =>
        item.type === "trapping" && item.isOwner && sourceOf(item)?.startsWith(PREFIX) &&
        ["misc", "poison"].includes(item.system.trappingType.value));
    const originals = new Map();
    for (const item of candidates) {
        const uuid = sourceOf(item);
        if (!originals.has(uuid)) originals.set(uuid, await fromUuid(uuid));
        const source = originals.get(uuid);
        if (source?.system.trappingType.value !== CATEGORY) continue;
        const action = source.effects.find(effect => effect.system.scriptData.some(script => script.trigger === "manual"));
        if (action) {
            const data = action.toObject();
            delete data._id;
            const legacy = item.effects.find(effect => effect.system.scriptData.some(script =>
                script.script === "await game.modules.get('wfrp4e-temple-of-spite').api.useGear(this.actor, this.item?.name ?? this.effect.name);"));
            if (legacy) {
                await legacy.update({ name: data.name, transfer: data.transfer, system: data.system });
            } else if (!item.effects.some(effect => effect.name === action.name)) {
                await item.createEmbeddedDocuments("ActiveEffect", [data]);
            }
        }
        await item.update({ "system.trappingType.value": CATEGORY });
    }
}
