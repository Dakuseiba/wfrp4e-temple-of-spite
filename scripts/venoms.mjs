const ID = "wfrp4e-temple-of-spite";
const VENOMS = {
    Manbane: { difficulty: "difficult", conditions: [["bleeding", 2], ["poisoned", 3]] },
    Sildru: { difficulty: "hard", conditions: [["unconscious", 1], ["poisoned", 2]] },
    Valikh: { difficulty: "difficult" }
};

const escape = text => foundry.utils.escapeHTML(text);
const t = (en, pl) => game.i18n.lang?.startsWith("pl") ? pl : en;
const invoke = "const api = game.modules.get('" + ID + "').api; ";

export function installVenoms({ skillCheck }) {
    const inProgress = new Set();

    async function coatWeapon(dose, selected) {
        if (!dose?.isOwner || !dose.actor || !Object.hasOwn(VENOMS, dose.name)) return false;
        if (inProgress.has(dose.uuid)) return false;
        if (dose.system.quantity.value < 1) {
            ui.notifications.warn(t("You have no doses left.", "Brak dawek trucizny."));
            return false;
        }
        const actor = game.user.targets.size === 1 ? [...game.user.targets][0].actor : dose.actor;
        if (!actor?.isOwner && !selected) {
            ui.notifications.warn(t("You cannot coat that actor’s weapons.", "Brak uprawnień do broni wybranej postaci."));
            return false;
        }
        const candidates = (actor?.itemTypes.weapon ?? []).filter(weapon => weapon.system.isMelee);
        if (!candidates.length && !selected) {
            ui.notifications.warn(t("There are no melee weapons to coat.", "Nie znaleziono broni do walki wręcz."));
            return false;
        }
        inProgress.add(dose.uuid);
        try {
            let weapon = selected;
            if (!weapon) {
                const id = await foundry.applications.api.DialogV2.wait({
                    window: { title: dose.name },
                    content: '<div class="form-group"><label>' + t("Melee weapon", "Broń do walki wręcz") +
                        '</label><select name="weapon">' + candidates.map(item =>
                            '<option value="' + item.id + '">' + escape(item.name) + "</option>").join("") +
                        "</select></div>",
                    buttons: [{
                        action: "coat", label: t("Apply one dose", "Nałóż jedną dawkę"), default: true,
                        callback: (_event, button) => button.form.elements.weapon.value
                    }],
                    rejectClose: false
                });
                if (!id) return false;
                weapon = actor.items.get(id);
            }
            if (!weapon?.isOwner || weapon.type !== "weapon" || !weapon.system.isMelee ||
                dose.system.quantity.value < 1) return false;
            const existing = weapon.effects.find(e => e.getFlag(ID, "bladeVenom"));
            if (existing) {
                ui.notifications.warn(t("Remove the current blade venom first.", "Najpierw usuń truciznę nałożoną na broń."));
                return false;
            }
            const [coating] = await weapon.createEmbeddedDocuments("ActiveEffect", [{
                name: dose.name, img: dose.img, origin: dose.uuid, transfer: true,
                flags: { [ID]: { bladeVenom: dose.name } },
                system: {
                    transferData: { type: "document", documentType: "Item" },
                    scriptData: [{
                        label: dose.name, trigger: "applyDamage",
                        script: invoke + "await api.venomHit(this.effect, args);"
                    }]
                }
            }]);
            if (!coating) return false;
            try {
                await dose.system.reduceQuantity();
            } catch (error) {
                await coating.delete();
                throw error;
            }
            return true;
        } finally {
            inProgress.delete(dose.uuid);
        }
    }

    async function venomHit(effect, args) {
        const name = effect.getFlag(ID, "bladeVenom");
        const venom = VENOMS[name];
        const { actor, totalWoundLoss, ward, wardRoll, abort } = args;
        // The system invokes applyDamage scripts after armour and TB, shortly
        // before it resolves the Ward. A saved blow never delivers the venom.
        if (!venom || !actor || abort || !(totalWoundLoss > 0) || (ward > 0 && wardRoll >= ward)) return;
        if (name === "Valikh") {
            if (actor.effects.some(e => e.getFlag(ID, "valikh"))) return;
            const combat = game.combats.find(c => c.started && c.combatants.some(turn => turn.actor?.uuid === actor.uuid));
            const triggers = [
                ["startRound", t("Valikh — Endurance", "Valikh — test Endurance"), "resist"],
                ["endRound", t("Valikh — Damage", "Valikh — obrażenia"), "damage"],
                ["manual", t("Resist Valikh", "Test Endurance"), "resist"],
                ["manual", t("Roll Valikh Damage", "Rzuć obrażenia Valikh"), "damage"]
            ];
            await actor.createEmbeddedDocuments("ActiveEffect", [{
                name, img: effect.img, origin: effect.origin,
                flags: { [ID]: { valikh: { combatId: combat?.id ?? null, onset: combat?.round ?? null } } },
                system: {
                    transferData: { type: "document", documentType: "Actor" },
                    scriptData: triggers.map(([trigger, label, phase]) => ({
                        trigger, label, script: invoke +
                            "await api.valikhRound(this.effect, args?.combat, '" + phase + "');"
                    }))
                }
            }]);
            return;
        }
        const result = await skillCheck(actor, "Endurance", "t", venom.difficulty, name);
        if (!result?.failed) return;
        for (const [status, count] of venom.conditions) await actor.addCondition(status, count);
    }

    async function valikhRound(effect, combat, phase) {
        const state = effect.getFlag(ID, "valikh");
        const actor = effect.parent;
        if (!state || !actor?.isOwner || !actor.effects.has(effect.id)) return;
        if (combat?.id === state.combatId && combat?.round <= state.onset) return;
        const key = combat ? combat.id + "." + combat.round : null;
        const previous = phase === "resist" ? "lastTest" : "lastDamage";
        if (key && state[previous] === key) return;
        if (key) await effect.setFlag(ID, "valikh", { ...state, [previous]: key });
        if (phase === "resist") {
            const result = await skillCheck(actor, "Endurance", "t", "difficult", "Valikh");
            if (result?.succeeded) await effect.delete();
        } else if (actor.status.wounds.value > 0) {
            const roll = await new Roll("1d10").evaluate();
            await roll.toMessage({ speaker: ChatMessage.getSpeaker({ actor }), flavor: "Valikh" });
            await actor.applyDamage(roll.total, {
                damageType: game.wfrp4e.config.DAMAGE_TYPE.IGNORE_AP, createMessage: true
            });
        }
    }

    return { coatWeapon, venomHit, valikhRound };
}
