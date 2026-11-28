const ID = "wfrp4e-temple-of-spite";
const HOUR = 3600;
const t = (en, pl) => game.i18n.lang?.startsWith("pl") ? pl : en;
const coreItem = id => fromUuid("Compendium.wfrp4e-core.items.Item." + id);
const icon = "icons/consumables/potions/bottle-bulb-corked-purple.webp";
const transferData = { type: "document", documentType: "Actor" };

export function installDraughts({ skillCheck, say }) {
    const tracked = new Map();
    const pending = new Set();
    const drinking = new Set();
    const now = () => game.time.worldTime;
    const states = actor => actor.effects.filter(e => e.getFlag(ID, "draught"));
    const find = (actor, type) => states(actor).find(e => e.getFlag(ID, "draught").type === type);
    const mods = (keys, amount) => keys.map(key => ({
        key: "system.characteristics." + key + ".modifier",
        mode: CONST.ACTIVE_EFFECT_MODES.ADD, value: String(amount), priority: 20
    }));
    async function heal(actor, amount) {
        const wounds = actor.status.wounds;
        await actor.update({ "system.status.wounds.value": Math.min(wounds.max, wounds.value + amount) });
    }
    async function clear(actor, name) {
        const status = actor.hasCondition(name);
        if (status) await status.delete();
    }
    async function roll(actor, formula, label) {
        const test = await new Roll(formula).evaluate();
        await test.toMessage({ speaker: ChatMessage.getSpeaker({ actor }), flavor: label });
        return test.total;
    }
    async function temporaryTrait(actor, id, name, specification) {
        const source = await coreItem(id);
        const data = source.toObject();
        delete data._id;
        delete data.folder;
        data.name = name;
        if (specification) data.system.specification = { value: specification };
        foundry.utils.setProperty(data, "flags.core.sourceId", source.uuid);
        const [item] = await actor.createEmbeddedDocuments("Item", [data]);
        return item;
    }
    async function effect(actor, name, state, { changes = [], statuses = [], scripts = [], art = icon } = {}) {
        const [entry] = await actor.createEmbeddedDocuments("ActiveEffect", [{
            name, img: art, changes, statuses,
            duration: state.until == null ? {} : { seconds: Math.max(0, state.until - now()), startTime: now() },
            flags: { [ID]: { draught: state } },
            system: { transferData, scriptData: scripts }
        }]);
        if (entry) tracked.set(actor.uuid, actor);
        return entry;
    }
    async function remove(entry, cleanItems = true) {
        if (!entry) return;
        const state = entry.getFlag(ID, "draught");
        const actor = entry.parent;
        if (cleanItems && state.itemIds?.length) {
            const owned = state.itemIds.filter(id => actor.items.has(id));
            if (owned.length) await actor.deleteEmbeddedDocuments("Item", owned);
        }
        await entry.delete({ templeKeepItems: !cleanItems });
    }

    async function useGear(actor, name, dose) {
        if (!actor?.isOwner) return false;
        dose ??= actor.items.find(item => item.type === "trapping" && item.name === name && item.system.quantity.value > 0);
        if (!dose?.isOwner || dose.system.quantity.value < 1) {
            ui.notifications.warn(t("You have no doses left.", "Nie masz kolejnej dawki."));
            return false;
        }
        if (drinking.has(dose.uuid)) return false;
        drinking.add(dose.uuid);
        try {
            let used = false;
            if (name === "Barvalk") {
                await clear(actor, "fatigued");
                await say(actor, "<strong>Barvalk</strong> · " + t("Undo one failed Endurance Test for cold exposure.", "Cofnij jeden niezdany Endurance Test z Cold Exposure."));
                used = true;
            } else if (name === "Hushalta") {
                if (find(actor, "sleep")) {
                    ui.notifications.warn(t("The actor is already sleeping under Hushalta.", "Postać nadal śpi pod wpływem Hushalta."));
                    return false;
                }
                const hours = await roll(actor, "1d10", "Hushalta — " + t("hours of sleep", "godziny snu"));
                const lastWake = actor.getFlag(ID, "hushaltaWake");
                const penalty = Number.isFinite(lastWake) && now() - lastWake < 10 * HOUR ? 40 : 20;
                await heal(actor, actor.characteristics.t.bonus);
                await effect(actor, "Hushalta — Sleep", { type: "sleep", until: now() + hours * HOUR,
                    nextHeal: now() + HOUR, penalty }, {
                    statuses: ["unconscious"],
                    scripts: [{ label: "Hushalta — Minor Infection / Festering Wound", trigger: "dialog",
                        script: "args.fields.slBonus += 2;",
                        options: { hideScript: "return args.item?.name !== 'Endurance' && args.data?.skill?.name !== 'Endurance';" } }]
                });
                used = true;
            } else if (name === "Vrasha") {
                const choice = await foundry.applications.api.DialogV2.wait({
                    window: { title: name },
                    content: "<p>" + t("Choose how to apply the dose.", "Wybierz sposób użycia dawki.") + "</p>",
                    buttons: [{ action: "wound", label: t("Apply to a wound", "Na ranę") },
                        { action: "scent", label: t("Mask scent", "Zamaskuj zapach") }],
                    rejectClose: false
                });
                if (choice === "wound") {
                    await clear(actor, "bleeding");
                    await heal(actor, 2);
                    await actor.addCondition("fatigued", 2);
                    used = true;
                } else if (choice === "scent") {
                    const uses = (actor.getFlag(ID, "vrashaUses") ?? 0) + 1;
                    await actor.setFlag(ID, "vrashaUses", uses);
                    const last = find(actor, "vrasha");
                    const itemIds = last?.getFlag(ID, "draught")?.itemIds ?? [];
                    if (!actor.items.some(item => item.type === "trait" && item.name === "Painless")) {
                        const item = await temporaryTrait(actor, "wMwSRDmgiF2IdCJr", "Painless");
                        if (item) itemIds.push(item.id);
                    }
                    const hours = uses < 10 ? await roll(actor, "1d10", "Vrasha — " + t("hours", "godziny")) : null;
                    if (last) await remove(last, false);
                    await effect(actor, "Vrasha", { type: "vrasha", itemIds, until: hours == null ? null : now() + hours * HOUR });
                    used = true;
                }
            } else if (name === "Witchbrew") {
                const minutes = await roll(actor, "2d10", name + " — " + t("minutes", "minuty"));
                await remove(find(actor, "witchbrew"));
                const frenzy = await coreItem("yRhhOlt18COq4e1q");
                const native = frenzy.effects.find(e => e.name === "Frenzy").toObject();
                const itemIds = [];
                if (!actor.items.some(item => item.type === "trait" && item.name === "Hatred (All)")) {
                    const hatred = await temporaryTrait(actor, "aE3pyW20Orvdjzj0", "Hatred (All)", "All");
                    if (hatred) itemIds.push(hatred.id);
                }
                await effect(actor, "Witchbrew — Frenzy", { type: "witchbrew", until: now() + minutes * 60, itemIds }, {
                    scripts: [
                        ...native.system.scriptData,
                        { trigger: "manual", label: t("All enemies are gone", "Wszyscy wrogowie zostali pokonani"),
                            script: "await game.modules.get('" + ID + "').api.witchbrewAfterCombat(this.actor);" }
                    ],
                    changes: native.changes, art: native.img
                });
                used = true;
            } else if (name === "Zha’Kheril") {
                await remove(find(actor, "ireleaf"));
                await effect(actor, name, { type: "ireleaf", phase: "initial", until: now() + HOUR }, {
                    changes: mods(["ws", "ag"], 5)
                });
                used = true;
            }
            if (used) await dose.system.reduceQuantity();
            return used;
        } finally {
            drinking.delete(dose.uuid);
        }
    }

    async function updateDraughts(actor, time) {
        if (!actor?.isOwner || pending.has(actor.uuid)) return;
        pending.add(actor.uuid);
        try {
            for (const entry of states(actor)) {
                const state = entry.getFlag(ID, "draught");
                if (state.type === "sleep" && time >= state.nextHeal) {
                    const hours = Math.floor((Math.min(time, state.until) - state.nextHeal) / HOUR) + 1;
                    if (hours > 0) await heal(actor, hours * actor.characteristics.t.bonus);
                    if (time < state.until) {
                        await entry.setFlag(ID, "draught", { ...state, nextHeal: state.nextHeal + hours * HOUR });
                    }
                }
                if (state.until == null || time < state.until) continue;
                await remove(entry);
                if (state.type === "ireleaf" && state.phase === "initial" && time < state.until + HOUR) {
                    await effect(actor, "Zha’Kheril — Aftereffect", { type: "ireleaf", phase: "after", until: state.until + HOUR },
                        { changes: mods(["ws", "ag"], -5) });
                } else if (state.type === "sleep") {
                    await actor.setFlag(ID, "hushaltaWake", state.until);
                    if (time < state.until + 2 * HOUR) {
                        await effect(actor, "Hushalta — Aftereffect", { type: "hushaltaAfter", until: state.until + 2 * HOUR },
                            { changes: mods(["i", "int"], -state.penalty) });
                    }
                }
            }
        } finally {
            pending.delete(actor.uuid);
            if (!states(actor).length) tracked.delete(actor.uuid);
        }
    }
    async function witchbrewAfterCombat(actor) {
        if (!actor?.isOwner) return;
        const result = await skillCheck(actor, "Cool", "wp", "difficult", "Witchbrew");
        if (result?.failed) await say(actor, "<strong>Witchbrew</strong> · " + t(
            "Attack the nearest living creature.", "Zaatakuj najbliższą żywą istotę."));
    }

    const addActor = actor => { if (actor && states(actor).length) tracked.set(actor.uuid, actor); };
    for (const actor of game.actors) addActor(actor);
    for (const token of canvas.tokens?.placeables ?? []) addActor(token.actor);
    Hooks.on("canvasReady", scene => { for (const token of scene.tokens?.placeables ?? []) addActor(token.actor); });
    Hooks.on("createActiveEffect", entry => {
        if (entry.getFlag(ID, "draught") && entry.parent?.documentName === "Actor") addActor(entry.parent);
    });
    Hooks.on("deleteActiveEffect", (entry, options, userId) => {
        const actor = entry.parent;
        const state = entry.getFlag(ID, "draught");
        if (!state?.itemIds?.length || !actor?.isOwner || options.templeKeepItems || userId !== game.user.id) return;
        const owned = state.itemIds.filter(id => actor.items.has(id));
        if (owned.length) void actor.deleteEmbeddedDocuments("Item", owned).catch(error => console.error(ID, error));
    });
    Hooks.on("updateWorldTime", time => {
        for (const actor of tracked.values()) {
            if (warhammer.utility.getActiveDocumentOwner(actor)?.id === game.user.id) {
                void updateDraughts(actor, time).catch(error => console.error(ID, error));
            }
        }
    });

    return { useGear, updateDraughts, witchbrewAfterCombat };
}
