import { installDarkMagic } from "./dark-magic.mjs";
import { installDraughts } from "./draughts.mjs";
import { installVenoms } from "./venoms.mjs";
import { refreshConsumables } from "./consumable-updates.mjs";
import { refreshEquipment } from "./equipment-updates.mjs";
import { configureSoulPacts, resistPact } from "./soul-pacts.mjs";
import { installGifts } from "./gifts-of-khaine.mjs";
import { installAssets } from "./assets.mjs";
import { installComplications, complicationsTitle } from "./complications.mjs";
import { descriptions } from "./description-data.mjs";
import { ID, registerSettings, t } from "./settings.mjs";

const pending = new Set();
const gifts = installGifts();

Hooks.once("init", () => {
    registerSettings();
    registerDarkMagicLore();
    installAssets();
    installComplications();

    const itemPrototype = CONFIG.Item.documentClass.prototype;
    const prepareBaseData = itemPrototype.prepareBaseData;
    itemPrototype.prepareBaseData = function() {
        // Translate the base text before WFRP4e appends the lore rules.
        if (["spell", "talent"].includes(this.type) && Object.hasOwn(descriptions, this.name)) {
            const copy = descriptions[this.name];
            const original = this._source.system.description?.value;
            if (original === copy.source) this.system.description.value = t(copy.en, copy.pl ?? original);
        }
        return prepareBaseData.call(this);
    };
});

async function materialiseLoadout(actor) {
    const references = actor.getFlag(ID, "loadout") ?? [];
    const loadout = await Promise.all(references.map(async ({ uuid, name, system, specialized }) => {
        const entry = await fromUuid(uuid);
        if (!entry || entry.documentName !== "Item") throw Error("Could not resolve " + uuid + " (" + name + ")");
        const data = entry.toObject();
        delete data._id;
        delete data.folder;
        delete data.sort;
        delete data.ownership;
        delete data._stats;
        data.name = name;
        data.system = foundry.utils.mergeObject(data.system, system ?? {}, { inplace: false });
        // Older loadout entries used the legacy Armour field. WFRP4e 9.5.2
        // stores the equip state in equipped for both Armour and Weapons.
        if (data.type === "armour" && system?.worn) {
            data.system.equipped = { ...data.system.equipped, ...system.worn };
            delete data.system.worn;
        }
        if (specialized) {
            for (const e of data.effects ?? []) {
                if (e.system?.scriptData) e.system.scriptData = e.system.scriptData.filter(s => s.trigger !== "immediate");
            }
            data.effects = data.effects.filter(e => e.system?.scriptData?.length || e.changes?.length);
        }
        foundry.utils.setProperty(data, "flags.core.sourceId", uuid);
        return data;
    }));
    for (const item of loadout) item._id = foundry.utils.randomID();
    if (actor.type === "vehicle") {
        for (const weapon of loadout.filter(item => item.type === "weapon" && item.system.consumesAmmo?.value)) {
            const compatible = loadout.filter(item => item.type === "ammunition" &&
                item.system.ammunitionType.value === weapon.system.ammunitionGroup.value);
            if (compatible.length === 1) weapon.system.currentAmmo = { value: compatible[0]._id };
        }
    }
    return loadout;
}

function prepareActorImports() {
    const ActorClass = CONFIG.Actor.documentClass;
    const original = ActorClass.prototype._preCreate;
    ActorClass.prototype._preCreate = async function(data, options, user) {
        if (!options.pack && !data.items?.length && this.getFlag(ID, "loadout")?.length) {
            try {
                const items = await materialiseLoadout(this);
                this.updateSource({ items }, { recursive: false });
                data = { ...data, items };
            } catch (error) {
                ui.notifications.error(error.message);
                throw error;
            }
        }
        return original.call(this, data, options, user);
    };
}

function prepareCompendiumSheets() {
    const ActorClass = CONFIG.Actor.documentClass;
    const getSheetClass = ActorClass.prototype._getSheetClass;
    const previewClasses = new WeakMap();
    const sourcePacks = new Set([ID + ".actors", ID + ".ships"]);

    ActorClass.prototype._getSheetClass = function(...args) {
        const SheetClass = getSheetClass.apply(this, args);
        if (!sourcePacks.has(this.pack) || this.items.size || !this.getFlag(ID, "loadout")?.length ||
            !SheetClass || !foundry.utils.isSubclass(SheetClass, foundry.applications.api.DocumentSheetV2)) {
            return SheetClass;
        }
        if (!previewClasses.has(SheetClass)) {
            const previews = new WeakMap();
            class TempleCompendiumSheet extends SheetClass {
                get document() {
                    return previews.get(this) ?? super.document;
                }

                get isEditable() {
                    return false;
                }

                async _prepareContext(options) {
                    if (!previews.has(this)) {
                        const source = super.document;
                        try {
                            const items = await materialiseLoadout(source);
                            // Keep the source in its pack untouched. The native sheet
                            // calculates stats from a temporary Actor and its Items.
                            const data = { ...source.toObject(), items };
                            const actor = new source.constructor(data, { pack: source.pack });
                            previews.set(this, actor);
                        } catch (error) {
                            console.warn(ID + " | Could not prepare " + source.name, error);
                            ui.notifications.warn(t(
                                "Some linked entries are unavailable. Check the required compendia.",
                                "Część odnośników jest niedostępna. Sprawdź dostęp do wymaganych kompendiów."));
                        }
                    }
                    return super._prepareContext(options);
                }
            }
            previewClasses.set(SheetClass, TempleCompendiumSheet);
        }
        return previewClasses.get(SheetClass);
    };
}

function occupied(scene, x, y, size) {
    return scene.tokens.some(token =>
        x < token.x + token.width * size && x + size > token.x &&
        y < token.y + token.height * size && y + size > token.y);
}

async function deploy(scene) {
    if (!scene || !game.user.isGM || pending.has(scene.id)) return [];
    const plan = scene.getFlag(ID, "cast") ?? [];
    if (!plan.length) return [];
    if (scene.tokens.some(token => token.getFlag(ID, "deployed"))) {
        ui.notifications.info(t("The encounter cast is already on this scene.", "Obsada jest już rozstawiona na tej scenie."));
        return [];
    }
    pending.add(scene.id);
    try {
        const tokens = [];
        const spacing = scene.grid.size;
        for (const { uuid, x, y, count, hidden } of plan) {
            const original = await fromUuid(uuid);
            if (!original) throw Error("Could not resolve " + uuid);
            const existing = game.actors.find(a => a.getFlag(ID, "castSource") === uuid || a._stats.compendiumSource === uuid);
            const actor = existing ?? await game.actors.importFromCompendium(original.compendium, original.id, {
                "flags.wfrp4e-temple-of-spite.castSource": uuid
            }, { renderSheet: false });
            if (!actor) throw Error("Could not import " + original.name);
            for (let i = 0; i < count; i++) {
                const width = actor.prototypeToken.width * spacing;
                const height = actor.prototypeToken.height * spacing;
                const xOffset = Math.floor(i / 6);
                let col = Math.min(x + xOffset, Math.floor((scene.width - width) / spacing));
                let row = Math.min(y + i % 6, Math.floor((scene.height - height) / spacing));
                const taken = () => occupied(scene, col * spacing, row * spacing, spacing) ||
                    tokens.some(token => token.x === col * spacing && token.y === row * spacing);
                while (taken() && row > 0) row--;
                while (taken() && col > 0) col--;
                const doc = await actor.getTokenDocument({ x: col * spacing, y: row * spacing, hidden });
                const source = doc.toObject();
                foundry.utils.setProperty(source, "flags." + ID + ".deployed", true);
                tokens.push(source);
            }
        }
        return await scene.createEmbeddedDocuments("Token", tokens);
    } catch (error) {
        ui.notifications.error(error.message);
        throw error;
    } finally {
        pending.delete(scene.id);
    }
}

function sceneFromElement(element) {
    const li = element[0] ?? element;
    const id = li.closest("[data-entry-id],[data-scene-id]")?.dataset;
    return game.scenes.get(id?.entryId ?? id?.sceneId);
}

async function skillCheck(actor, name, characteristic, difficulty, title, slBonus = 0) {
    const opts = { fields: { difficulty, slBonus }, appendTitle: " — " + title, skipTargets: true };
    const found = actor.items.find(i => i.type === "skill" && i.name === name);
    const test = found || !characteristic ? await actor.setupSkill(found ?? name, opts) :
        await actor.setupCharacteristic(characteristic, opts);
    if (!test) return null;
    await test.roll();
    return test;
}

async function say(actor, content) {
    const speaker = ChatMessage.getSpeaker({ actor });
    return ChatMessage.create({ content, speaker });
}

function damageIgnoreAP(args) {
    args.applyAP = false;
}

async function bladewind(args) {
    const skills = args.actor.items.filter(i => i.type === "skill" && i.name.startsWith("Melee ("));
    const best = skills.sort((a,b) => b.system.total.value - a.system.total.value)[0];
    const result = await skillCheck(args.actor, best?.name ?? "Melee (Basic)", "ws", "difficult", "Bladewind");
    if (result?.failed) args.applyAP = false;
}

async function darkHand(args) {
    const loc = args.loc;
    const layers = args.AP.layers ?? [];
    const destroyed = [];
    for (const layer of layers) {
        const armour = args.actor.items.get(layer.source?.id ?? layer.itemId);
        if (!armour || armour.type !== "armour" || layer.magical) continue;
        const current = armour.system.AP?.[loc] ?? 0;
        if (current <= 0) continue;
        await armour.update({ ["system.AP." + loc]: 0 });
        destroyed.push(armour.name);
        args.AP.value = Math.max(0, args.AP.value - layer.value);
        layer.value = 0;
    }
    if (destroyed.length) args.extraMessages.push("Dark Hand of Destruction — " + destroyed.join(", "));
}

function soulStealer(args) {
    args.applyAP = false;
    args.applyTB = false;
}

async function empowerDoombolt(args, item) {
    const actor = item?.actor ?? args?.actor;
    if (!actor) return;
    const legacy = item?.name?.includes("(Flariel)");
    const test = await skillCheck(actor, legacy ? "Language (Magick)" : "Lore (Magic)", legacy ? "int" : "int",
        legacy ? "hard" : "challenging", "Doombolt");
    if (!test) return;
    if (test.succeeded) {
        await say(actor, "<strong>Doombolt</strong> · " + t("+4 Damage", "+4 do obrażeń"));
        return;
    }
    const pack = game.packs.get("wfrp4e-core.tables");
    const table = await pack.getIndex().then(i => i.find(x => x.name === "Major Miscast Table"));
    if (table) await (await pack.getDocument(table._id)).draw();
}

function doubleDhar({ test }) {
    if (test?.constructor?.name !== "ChannelTest" || !test.item?.name?.includes("(Dhar)")) return;
    const sl = Number(test.result.SL);
    if (sl > 0) test.result.SL = "+" + (2 * sl);
}

function castingSL(source) {
    return Number(source?.result?.SL) || 0;
}
async function shroud(actor, source) {
    if (!actor || !source?.result) return;
    const levels = castingSL(source);
    if (levels > 0) await actor.addCondition("fatigued", levels);
    const result = await skillCheck(actor, "Cool", "wp", "challenging", "Shroud of Despair");
    if (result?.failed) await actor.addCondition("broken");
}
async function word(actor, source) {
    if (!actor || !source?.result) return;
    const choice = await foundry.applications.api.DialogV2.wait({
        window: { title: "Word of Pain" },
        content: "<p>" + t("Choose a Test to resist the spell.", "Wybierz test obrony przed zaklęciem.") + "</p>",
        buttons: [
            { action: "cool", label: "Cool" },
            { action: "endurance", label: "Endurance" }
        ],
        rejectClose: false
    });
    if (!choice) return;
    const sl = castingSL(source);
    const result = await skillCheck(actor, choice === "cool" ? "Cool" : "Endurance",
        choice === "cool" ? "wp" : "t", "difficult", "Word of Pain", -sl);
    if (!result?.failed) return;
    const caster = ChatMessage.getSpeakerActor(source.context?.speaker);
    const rounds = Math.max(1, caster?.characteristics.wp.bonus ?? 1);
    await actor.createEmbeddedDocuments("ActiveEffect", [{
        name: "Word of Pain", img: "icons/svg/daze.svg",
        duration: game.combat?.started ? { rounds, startRound: game.combat.round, startTurn: game.combat.turn }
            : { seconds: rounds * (CONFIG.time.roundTime ?? 6), startTime: game.time.worldTime },
        system: { transferData: { type: "document", documentType: "Actor" },
            scriptData: [{ trigger: "dialog", label: "Word of Pain", script: "args.fields.slBonus -= " + Math.max(1, sl) + ";" }] }
    }]);
}

function registerDarkMagicLore() {
    const config = game.wfrp4e.config;
    config.magicLores.templeDark = "Dark Magic";
    config.magicWind.templeDark = "Dhar";
    const pactsPage = "@UUID[Compendium." + ID + t(
        ".journals-en.JournalEntry.52354a83a7f364a6.JournalEntryPage.7d95025d5410de1b",
        ".journals-pl.JournalEntry.b3445073684f21de.JournalEntryPage.a2d22874bf3f17b5") +
        "]{" + t("Soul Pacts", "Pakty duszy") + "}";
    config.loreEffectDescriptions.templeDark = t(
        "When a spell inflicts Wounds and its Casting Test exceeds its CN by <strong>3 SL</strong> or more, " +
        "you may apply one effect from a known Soul Pact in addition to Overcasting. " +
        "After applying damage, click <strong>Apply Soul Pact</strong> on the spell card. " + pactsPage + "." +
        "<br>On a Casting Test from this Lore or a Channelling (Dhar) Test, treat every Miscast as a Major Miscast " +
        "unless you have Instinctive Diction. Ingredients do not reduce the severity. An 8 on the units die causes " +
        "a Major Miscast and 1 Corruption Point. Roll on " + complicationsTitle() + " if the Casting Test exceeds its CN " +
        "by more than 4 SL, the spell is dispelled or a ritual is interrupted. Casting these spells moves Elves towards Dark Yenlui.",
        "Gdy zaklęcie zada obrażenia, a wynik Casting Test przekroczy CN o co najmniej <strong>3 SL</strong>, " +
        "możesz zastosować jeden efekt z jednego posiadanego paktu i połączyć go z Overcasting. " +
        "Po rozliczeniu obrażeń kliknij <strong>Zastosuj pakt duszy</strong> na karcie zaklęcia. " + pactsPage + "." +
        "<br>Przy Casting Test z tej Lore lub Channelling (Dhar) każdy Miscast traktuj jako Major Miscast, " +
        "chyba że masz Instinctive Diction. Ingredients nie zmniejszają ciężaru Miscast. Wynik 8 na kości jedności " +
        "powoduje Major Miscast i 1 Corruption Point. Jeśli przekroczysz CN o więcej niż 4 SL, zaklęcie zostanie " +
        "rozproszone albo rytuał zostanie przerwany, rzuć na tabelę „" + complicationsTitle() + "”. " +
        "Rzucanie tych zaklęć przesuwa elfów w stronę Dark Yenlui.");
}

Hooks.once("setup", () => {
    const config = game.wfrp4e.config;
    config.ammunitionGroups.templeChainHarpoon = "Barbed Chain Harpoon";
    installDarkMagic();
    config.weaponQualities.barbedBoltTemple = "Barbed Bolt";
    config.qualityDescriptions.barbedBoltTemple = t(
        "A wounded target must Dodge (+0) or fall Prone and be dragged.",
        "Zraniony cel wykonuje Dodge (+0) albo otrzymuje Prone i jest wleczony.");
    prepareActorImports();
    prepareCompendiumSheets();
});

Hooks.on("getSceneContextOptions", (_html, options) => {
    options.push({
        name: t("Deploy encounter cast", "Rozstaw obsadę"),
        icon: '<i class="fa-solid fa-people-group"></i>',
        condition: el => game.user.isGM && Boolean(sceneFromElement(el)?.getFlag(ID, "cast")?.length),
        callback: el => deploy(sceneFromElement(el))
    });
});

Hooks.once("ready", () => {
    game.modules.get(ID).api = { materialiseLoadout, deploy, shroud, word, configureSoulPacts, resistPact,
        ...installVenoms({ skillCheck }), ...installDraughts({ skillCheck, say }), ...gifts,
        ignoreAP: damageIgnoreAP, bladewind, darkHand, soulStealer, empowerDoombolt, doubleDhar };
    if (game.users.activeGM?.id === game.user.id) {
        const items = [...game.items, ...[...game.actors].flatMap(actor => actor.items.contents)];
        void refreshConsumables(items).then(() => refreshEquipment(items)).catch(error => console.error(ID, error));
    }
});
