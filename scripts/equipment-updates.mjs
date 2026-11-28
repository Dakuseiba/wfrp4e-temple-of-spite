const ID = "wfrp4e-temple-of-spite";
const PREFIX = "Compendium." + ID + ".gear.Item.";
const RULES_PREFIX = "Compendium." + ID + ".rules.Item.";
const OLD_ICON = "modules/wfrp4e-core/icons/spells/illusion.png";
const NEW_ICON = "modules/" + ID + "/assets/dark-magic.webp";
const COINS = ["gc", "ss", "bp"];
const BLADE_VENOMS = new Set(["Manbane", "Sildru", "Valikh"]);

export async function refreshEquipment(items) {
    const originals = new Map();
    for (const item of items) {
        if (!item.isOwner) continue;
        if (item.type === "spell" && item.system.lore.chosen === "templeDark" && item.img === OLD_ICON) {
            await item.update({ img: NEW_ICON });
            continue;
        }
        const uuid = item._stats?.compendiumSource ?? item.getFlag("core", "sourceId");
        if (item.type === "talent" && ["Gifts of Khaine", "Soul Pact"].includes(item.name) && uuid?.startsWith(RULES_PREFIX)) {
            const known = item.name === "Gifts of Khaine"
                ? ["Configure Gifts of Khaine", "Use Gift of Khaine"] : ["Configure Soul Pacts"];
            const rawDescription = item._source.system.description.value;
            const legacyGift = item.name === "Gifts of Khaine" &&
                /^<p>(Zapisz dary znane postaci|Po zadaniu Wound w walce wręcz|Po inicjacji do kultu Khaine’a otrzymujesz ten talent za 0 PD\.)/.test(rawDescription);
            if (!legacyGift && known.every(label => item.effects.some(effect => effect.name === label))) continue;
            if (!originals.has(uuid)) originals.set(uuid, await fromUuid(uuid));
            const source = originals.get(uuid);
            if (!source) continue;
            const missing = source.effects.filter(effect => !item.effects.some(current => current.name === effect.name));
            if (missing.length) await item.createEmbeddedDocuments("ActiveEffect", missing.map(effect => {
                const data = effect.toObject();
                delete data._id;
                return data;
            }));
            if (legacyGift) {
                const description = rawDescription.replace("Po inicjacji do kultu Khaine’a otrzymujesz ten talent za 0 PD.",
                    "Otrzymujesz ten talent po inicjacji do kultu Khaine’a.");
                await item.update({ "system.description.value": description !== rawDescription ?
                    description : source._source.system.description.value });
            }
            continue;
        }
        if (!uuid?.startsWith(PREFIX)) continue;
        const missingPrice = item.system.price && COINS.every(coin => !item.system.price[coin]);
        const missingAvailability = item.system.availability && !item.system.availability.value;
        const oldArtillery = item.type === "weapon" && item.system.ammunitionGroup.value === "vehicle";
        const oldVenomIcon = BLADE_VENOMS.has(item.name) && item.img === "icons/svg/poison.svg";
        if (!(missingPrice || missingAvailability || oldArtillery || oldVenomIcon)) continue;
        if (!originals.has(uuid)) originals.set(uuid, await fromUuid(uuid));
        const source = originals.get(uuid);
        if (!source) continue;

        const update = {};
        if (oldVenomIcon) update.img = source.img;
        if (missingPrice && COINS.some(coin => source.system.price?.[coin])) {
            update["system.price"] = Object.fromEntries(COINS.map(coin => [coin, source.system.price[coin] ?? 0]));
        }
        if (missingAvailability && source.system.availability?.value) {
            update["system.availability.value"] = source.system.availability.value;
        }
        const group = source.system.ammunitionGroup?.value;
        if (oldArtillery && ["crossbow", "templeChainHarpoon"].includes(group)) {
            update["system.ammunitionGroup.value"] = group;
            update["system.consumesAmmo.value"] = true;
            const ammo = item.actor?.items.filter(ammo => ammo.type === "ammunition" &&
                ammo.system.ammunitionType.value === group &&
                ammo.name === (group === "crossbow" ? "Bolt (Ballista)" : "Barbed Chain Harpoon"));
            update["system.currentAmmo.value"] = ammo?.length === 1 ? ammo[0].id : "";
            const note = source.system.description.value.match(/<p><strong>Amunicja<\/strong>[^<]*<\/p>$/)?.[0];
            if (note && !item.system.description.value?.includes(note)) {
                update["system.description.value"] = (item.system.description.value ?? "") + note;
            }
        }
        if (Object.keys(update).length) await item.update(update);
    }
}
