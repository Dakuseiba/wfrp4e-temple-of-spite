import { GIFTS } from "./gift-data.mjs";

const ID = "wfrp4e-temple-of-spite";
const TITLE = "Gifts of Khaine";
const ICON = "modules/wfrp4e-core/icons/talents/talent.png";
const CLAIM_STATUS = "temple-khaine-claim";
const CANCEL_TEST = { resolveClose: true };
const t = (en, pl) => game.i18n.lang?.startsWith("pl") ? pl : en;
const esc = value => foundry.utils.escapeHTML(String(value ?? ""));
const fromCore = gameKey => game.i18n.localize(gameKey);
const selectedTargets = () => [...new Map(Array.from(game.user.targets).filter(token => token.actor)
    .map(token => [token.actor.uuid, token])).values()];
const talentOf = actor => actor?.items.find(item => item.type === "talent" && item.name === TITLE);
const scripts = (trigger, label, functionName) => ({
    trigger, label, script: "await game.modules.get('" + ID + "').api." + functionName + ";"
});

function giftsOf(talent) {
    const chosen = talent.getFlag(ID, "knownGifts") ?? talent.actor?.getFlag(ID, "giftDefaults") ?? [];
    return GIFTS.filter(([id]) => chosen.includes(id));
}

export async function configureGifts(talent) {
    if (!talent?.actor || !talent.isOwner) return false;
    const known = new Set(giftsOf(talent).map(([id]) => id));
    const list = GIFTS.map(([id, name, sl]) => '<label><input type="checkbox" name="gift" value="' + id +
        '"' + (known.has(id) ? " checked" : "") + '> ' + name + " (" + sl + " SL)</label>").join("");
    const picks = await foundry.applications.api.DialogV2.wait({
        window: { title: TITLE },
        content: "<p>" + t("Record the Gifts known to this character. Initiated player characters normally choose 1–3.",
            "Zapisz dary znane postaci. Przy inicjacji postać gracza wybiera z MG od 1 do 3 darów.") +
            '</p><div class="form-group stacked">' + list + '</div>',
        buttons: [{ action: "save", label: t("Save", "Zapisz"), default: true,
            callback: (_event, button) => new FormData(button.form).getAll("gift") }],
        rejectClose: false
    });
    if (!picks) return false;
    if (talent.actor.type === "character" && picks.length > 3) {
        ui.notifications.warn(t("Select at most three Gifts.", "Wybierz maksymalnie trzy dary."));
        return false;
    }
    await talent.setFlag(ID, "knownGifts", picks);
    return true;
}

function confirmationDealsDamage(html) {
    const parsed = document.createElement("template");
    parsed.innerHTML = html;
    const amount = parsed.content.querySelector(".applied-breakdown");
    return amount && !amount.closest("[style*='line-through']") &&
        Number(amount.textContent.match(/^\s*:\s*(\d+)/)?.[1]) > 0;
}

function opposedContext(message) {
    const data = message.system.opposedTestData;
    const result = data?.opposeResult;
    if (result?.winner !== "attacker" || !result.confirmation || !confirmationDealsDamage(result.confirmation)) return;
    const opposed = message.system.opposedTest;
    const test = opposed.attackerTest;
    const actor = test?.actor;
    if (!talentOf(actor)) return;
    const weapon = test.item;
    if (weapon?.attackType !== "melee") return;
    return { actor, target: opposed.defenderTest?.actor, weapon: weapon.type === "weapon" ? weapon : null,
        targetSpeaker: opposed.defenderTest?.context.speaker, message };
}

function fortune(actor) {
    return Number(actor.system.status.fortune?.value ?? actor.getFlag(ID, "giftFortune") ?? 0);
}

function changeFortune(actor, amount) {
    return actor.system.status.fortune ? actor.update({ "system.status.fortune.value": fortune(actor) + amount })
        : actor.setFlag(ID, "giftFortune", fortune(actor) + amount);
}

function post(actor, name, content, original) {
    return ChatMessage.create({ speaker: ChatMessage.getSpeaker({ actor }), content: "<p><strong>" + name + "</strong></p>" + content,
        ...(original ? { whisper: original.whisper, blind: original.blind } : {}) });
}

function testSpeaker(token) {
    return token?.actor?.speakerData(token.document);
}

async function chooseUse(talent, context) {
    const gifts = giftsOf(talent);
    if (!gifts.length) {
        ui.notifications.warn(t("Record your Gifts on the Gifts of Khaine talent first.",
            "Najpierw zapisz znane dary na talencie Gifts of Khaine."));
        return;
    }
    const options = gifts.map(([id, name, sl]) => '<option value="' + id + '">' + name + " (" + sl + " SL)</option>").join("");
    const how = (_event, button) => ({ use: button.dataset.action,
        gift: button.form.elements.gift.value, killed: button.form.elements.killed.checked });
    return foundry.applications.api.DialogV2.wait({
        window: { title: "Use Gift of Khaine" },
        content: "<p>" + t("Choose a Gift after your melee hit drew blood.", "Wybierz dar po zranieniu przeciwnika w walce wręcz.") +
            '</p><div class="form-group"><label>' + t("Gift", "Dar") + '</label><select name="gift">' + options +
            '</select></div><label><input type="checkbox" name="killed"' +
            (context.target?.hasCondition("dead") ? " checked" : "") + '> ' +
            t("This blow killed the opponent", "Ten cios zabił przeciwnika") + '</label>',
        buttons: [
            { action: "test", label: t("Roll Weapon Skill", "Rzuć Weapon Skill"), default: true, callback: how },
            ...(fortune(talent.actor) > 0 ? [{ action: "fortune", label: t("Spend 1 Fortune", "Wydaj 1 Fortune"), callback: how }] : []),
            { action: "cancel", label: t("Cancel", "Anuluj"), callback: () => false }
        ],
        rejectClose: false
    });
}

async function pickWeapon(actor, weapons, title) {
    if (weapons.length <= 1) return weapons[0];
    const choices = weapons.map(weapon => '<option value="' + weapon.id + '">' + esc(weapon.name) + "</option>").join("");
    const id = await foundry.applications.api.DialogV2.wait({
        window: { title }, content: '<select name="weapon">' + choices + "</select>",
        buttons: [{ action: "pick", label: t("Select", "Wybierz"), default: true,
            callback: (_event, button) => button.form.elements.weapon.value }], rejectClose: false
    });
    return actor.items.get(id);
}

async function prepareTargets(id, context) {
    const { actor, target } = context;
    const current = selectedTargets().filter(token => token.actor.uuid !== actor.uuid);
    const result = { ...context };
    if (!target && current.length === 1) {
        result.target = current[0].actor;
        result.targetSpeaker = testSpeaker(current[0]);
    }
    const melee = (actor.itemTypes.weapon ?? []).filter(weapon => weapon.system.isMelee);
    if (id === "hand" || id === "eternal") {
        if (!result.target) return ui.notifications.warn(t("Target the opponent struck by the blow.", "Oznacz przeciwnika zranionego ciosem."));
        if (id === "eternal" && result.target.effects.some(effect => effect.getFlag(ID, "khaineClaim"))) {
            return ui.notifications.warn(t("Khaine has already claimed this soul.", "Khaine już pochwycił tę duszę."));
        }
    }
    if (id === "dagger" || id === "sting") {
        result.weapon ??= await pickWeapon(actor, melee, t("Select the weapon used for the blow", "Wybierz broń, którą zadano cios"));
        if (!result.weapon) return ui.notifications.warn(t("Select a melee weapon.", "Wybierz broń do walki wręcz."));
    }
    if (id === "hidden") {
        const daggers = melee.filter(weapon => weapon.system.weaponGroup.value === "basic");
        result.weapon = await pickWeapon(actor, daggers, t("Select your dagger for the Melee (Basic) attack", "Wybierz sztylet do ataku Melee (Basic)"));
        if (!result.weapon) return ui.notifications.warn(t("Choose a dagger using Melee (Basic).", "Wybierz sztylet korzystający z Melee (Basic)."));
    }
    if (id === "cry") {
        result.targets = current.length ? current.map(token => token.actor) : [result.target].filter(Boolean);
        if (!result.targets.length) return ui.notifications.warn(t("Target opponents within your weapon’s reach.", "Oznacz przeciwników w zasięgu broni."));
        const reach = result.weapon?.system.Reach ?? t("melee", "walka wręcz");
        const confirmed = await foundry.applications.api.DialogV2.confirm({
            window: { title: "Cry of War" },
            content: "<p>" + t("Confirm these enemies are within reach", "Potwierdź, że wskazani przeciwnicy są w zasięgu broni") +
                " (" + esc(reach) + ").</p><p>" + result.targets.map(enemy => esc(enemy.name)).join(", ") + "</p>",
            rejectClose: false
        });
        if (!confirmed) return;
    }
    return result;
}

function immediate(target, name, source, data, method) {
    const script = scripts("immediate", name, method + "(this.actor, this.effect.getFlag('" + ID + "', 'giftPrompt'))");
    script.options = { deleteEffect: true, immediate: { deleteEffect: true } };
    return target.applyEffect({ effectData: [{
        name, img: ICON, origin: source.uuid, transfer: false, flags: { [ID]: { giftPrompt: data } },
        system: { scriptData: [script], transferData: { type: "document", documentType: "Actor" } }
    }] });
}

async function giftTerror(actor, { source }) {
    const test = await actor.setupSkill(fromCore("NAME.Cool"), { terror: true, skipTargets: true, appendTitle: " — Cry of War" }, CANCEL_TEST);
    if (!test) return;
    await test.roll();
    await actor.applyFear(1, source);
    if (test.failed) await actor.addCondition("broken", 1 + Math.max(0, -Number(test.result.SL)));
}

async function giftDefence(actor, { sourceTest }) {
    const source = game.messages.get(sourceTest)?.system?.test;
    if (!source) return;
    const test = await actor.setupSkill(fromCore("NAME.Cool"), { skipTargets: true, appendTitle: " — Hand of Khaine" }, CANCEL_TEST);
    if (!test) return;
    await test.roll();
    const attack = Number(source.result.SL);
    const defence = Number(test.result.SL);
    const wins = attack > defence || (attack === defence && source.target > test.target);
    if (wins) await actor.addCondition("surprised");
    return post(actor, "Hand of Khaine", "<p>" + esc(source.actor.name) + " (" + attack + " SL) · " +
        esc(actor.name) + " (" + defence + " SL)" + (wins ? " · Surprised" : "") + "</p>", test.message);
}

function timer(actor, id) {
    const combat = game.combats.find(combat => combat.started && combat.combatants.some(entrant => entrant.actor?.uuid === actor.uuid));
    const index = combat?.turns.findIndex(entrant => entrant.actor?.uuid === actor.uuid);
    const rounds = id === "sting" ? 6 : 1;
    const round = combat && (id === "sting" ? combat.round + 6 : combat.round + (index <= combat.turn ? 1 : 0));
    return {
        combat: combat?.id, round, turn: id === "sting" ? combat?.turn : index, after: id === "dagger" || id === "touch",
        expiresAt: game.time.worldTime + rounds * (Number(CONFIG.time.roundTime) || 6), rounds
    };
}

function expires(state) {
    const combat = state.combat && game.combats.get(state.combat);
    if (!combat?.started) return Boolean(state.combat) || game.time.worldTime >= state.expiresAt;
    return combat.round > state.round || (combat.round === state.round && (state.after ? combat.turn > state.turn : combat.turn >= state.turn));
}

function effectDuration(timing) {
    const combat = timing.combat && game.combats.get(timing.combat);
    return combat?.started ? { combat: combat.id, rounds: timing.rounds,
        startRound: combat.round, startTurn: combat.turn, seconds: null }
        : { seconds: Math.max(1, timing.expiresAt - game.time.worldTime), startTime: game.time.worldTime,
            combat: null, rounds: null, turns: null };
}

function testGiftBonus(effect, test) {
    const id = effect.getFlag(ID, "giftTimed")?.id;
    const item = test.item;
    const name = item?.name ?? "";
    const dodge = name === fromCore("NAME.Dodge") || name === "Dodge";
    const meleeName = fromCore("NAME.Melee");
    const melee = item?.attackType === "melee" || name === meleeName || name.startsWith(meleeName + " (") || /^Melee(?: \(|$)/i.test(name);
    if (!(id === "dance" ? dodge : id === "touch" && melee)) return;
    const key = "templeGiftBonus";
    test.preData.slBonus = Number(test.preData.slBonus || 0) - Number(test.preData[key] || 0) + (id === "dance" ? 2 : 3);
    test.preData[key] = id === "dance" ? 2 : 3;
}

function giftWeapon(effect, item) {
    const state = effect.getFlag(ID, "giftTimed");
    if (item?.id !== state?.weapon) return;
    for (const name of ["damaging", "magical", "precise"]) {
        if (!item.system.qualities.value.some(quality => quality.name === name)) item.system.qualities.value.push({ name, value: null });
    }
}

async function giftPoison(effect, args) {
    const state = effect.getFlag(ID, "giftTimed");
    if (args.sourceItem?.id !== state?.weapon || args.abort || !(args.totalWoundLoss > 0) ||
        (args.ward > 0 && args.wardRoll >= args.ward)) return;
    const condition = game.wfrp4e.config.statusEffects.find(effect => effect.id === "poisoned" || effect.statuses?.includes("poisoned"));
    if (args.actor.isOwner) return args.actor.addCondition("poisoned", 1);
    if (condition) await args.actor.applyEffect({ effectData: [foundry.utils.deepClone(condition)] });
}

async function createTimed(actor, id, name, weapon) {
    const timing = timer(actor, id);
    const state = { ...timing, id, weapon: weapon?.id };
    const old = actor.effects.find(effect => {
        const previous = effect.getFlag(ID, "giftTimed");
        return previous?.id === id && previous.weapon === state.weapon;
    });
    const duration = effectDuration(timing);
    const script = {
        dagger: { ...scripts("prepareItem", name, "giftWeapon(this.effect, args.item)"),
            script: "game.modules.get('" + ID + "').api.giftWeapon(this.effect, args.item);" },
        sting: scripts("applyDamage", name, "giftPoison(this.effect, args)"),
        dance: scripts("preRollTest", name, "testGiftBonus(this.effect, args.test)"),
        touch: scripts("preRollTest", name, "testGiftBonus(this.effect, args.test)")
    }[id];
    if (old) return old.update({ duration, ["flags." + ID + ".giftTimed"]: state });
    return actor.createEmbeddedDocuments("ActiveEffect", [{
        name: weapon ? name + " — " + weapon.name : name, transfer: false, img: ICON, duration,
        flags: { [ID]: { giftTimed: state } }, system: {
            transferData: { type: "document", documentType: "Actor" }, scriptData: [script]
        }
    }]);
}

async function markDarkYenlui(actor, message) {
    const species = actor.system.details.species?.value ?? "";
    if (!/^(helf|asur)$|high elf|elf wysoki|wysoki elf/i.test(species)) return;
    const data = await fromUuid("Compendium.wfrp4e-helf.items.Item.OYZRKYmRKD1mei7j");
    if (!data) return post(actor, TITLE, "<p>Dark Yenlui</p>", message);
    let state = actor.items.find(item => item.type === "psychology" &&
        /yenlui/i.test(item.name));
    if (!state) {
        const source = data.toObject();
        delete source._id;
        delete source.folder;
        delete source._stats;
        for (const effect of source.effects) delete effect._stats;
        [state] = await actor.createEmbeddedDocuments("Item", [source]);
    }
    if (state) await setDarkYenlui(state);
}

async function setDarkYenlui(item) {
    const name = fromCore("WFRP4E.YenluiDark");
    await item.update({ name, "system.description.value": fromCore("WFRP4E.YenluiDarkDesc") });
    const stateEffect = item.effects.find(effect => /yenlui/i.test(effect.name));
    if (stateEffect && stateEffect.name !== name) await stateEffect.update({ name });
}

export function installGifts() {
    const pending = new Set();
    const resolving = new Set();
    const timed = new Set();
    const track = effect => {
        if (game.user.isGM && effect.getFlag(ID, "giftTimed")) timed.add(effect.uuid);
    };
    async function expire() {
        if (game.users.activeGM?.id !== game.user.id) return;
        for (const uuid of timed) {
            const effect = fromUuidSync(uuid);
            if (!effect) timed.delete(uuid);
            else if (expires(effect.getFlag(ID, "giftTimed"))) {
                timed.delete(uuid);
                await effect.delete();
            }
        }
    }
    Hooks.on("createActiveEffect", track);
    Hooks.on("deleteActiveEffect", effect => timed.delete(effect.uuid));
    Hooks.once("ready", async () => {
        if (!game.user.isGM) return;
        const actors = new Set(game.actors.contents);
        for (const scene of game.scenes) for (const token of scene.tokens) {
            if (!token.actorLink && token.actor) actors.add(token.actor);
        }
        for (const actor of actors) for (const effect of actor.effects) track(effect);
        if (game.users.activeGM?.id !== game.user.id) return;
        try {
            await expire();
            for (const actor of actors) for (const effect of actor.effects) {
                if (effect.isTemporary) continue;
                if (effect.getFlag(ID, "khaineClaim")) await effect.update({ statuses: [CLAIM_STATUS] });
                else if (effect.getFlag(ID, "giftTimed")) {
                    await effect.update({ duration: effectDuration(effect.getFlag(ID, "giftTimed")) });
                }
            }
        } catch (error) {
            console.error(ID, error);
        }
    });
    for (const event of ["updateCombat", "deleteCombat", "updateWorldTime"]) {
        Hooks.on(event, () => void expire().catch(error => console.error(ID, error)));
    }
    Hooks.on("renderChatMessageHTML", (message, html) => {
        if (message.type !== "opposed" || !message.isContentVisible ||
            !message.system.opposedTestData?.opposeResult?.confirmation) return;
        const context = opposedContext(message);
        const container = html.querySelector(".message-content");
        if (!context?.actor.isOwner || !container) return;
        const button = document.createElement("button");
        button.type = "button";
        button.dataset.templeKhaine = "";
        button.textContent = "Use Gift of Khaine";
        container.append(button);
        button.addEventListener("click", async () => {
            button.disabled = true;
            try {
                const current = opposedContext(message);
                if (current) await useGift(talentOf(current.actor), current);
            } catch (error) {
                console.error(ID, error);
                ui.notifications.error(error.message);
            } finally {
                button.disabled = false;
            }
        });
    });

    const activationOf = message => message?.type === "test" ? message.system.testData?.context?.templeGift : undefined;
    Hooks.on("preCreateChatMessage", message => {
        const activation = activationOf(message);
        if (activation && !activation.firstRoll) {
            message.updateSource({ "system.testData.context.templeGift.firstRoll": message.id ?? message.system.testData.context.messageId });
        }
    });
    Hooks.on("createChatMessage", message => {
        const activation = activationOf(message);
        if (activation?.firstRoll && activation.firstRoll !== message.id) settleFromChat(message, activation);
    });
    Hooks.on("updateChatMessage", (message, change) => {
        if (!foundry.utils.getProperty(change, "system.testData.result")) return;
        const activation = activationOf(message);
        if (activation?.firstRoll) settleFromChat(message, activation);
    });

    function settleFromChat(message, activation) {
        const author = game.users.get(activation.user);
        const responsible = author?.active ? author : game.users.activeGM;
        if (responsible?.id !== game.user.id) return;
        void resolveTestGift(message, activation).catch(error => {
            console.error(ID, error);
            ui.notifications.error(error.message);
        });
    }

    async function resolveTestGift(message, activation = activationOf(message)) {
        const first = game.messages.get(activation?.firstRoll);
        if (!first?.isOwner || first.getFlag(ID, "giftResolved") || resolving.has(first.id)) return;
        const test = message.system.test;
        if (!test?.actor?.isOwner) return;
        const gift = GIFTS.find(([id]) => id === activation.gift);
        if (!gift) return;
        const [id, name, required] = gift;
        resolving.add(first.id);
        try {
            if (!test.succeeded || Number(test.result.SL) < required) {
                if (first.id === message.id && !test.context.previousResult) {
                    const explanation = t("You need a successful test with at least " + required + " SL. A successful reroll can activate this Gift.",
                        "Potrzebujesz udanego testu z co najmniej " + required + " SL. Udany przerzut może aktywować ten dar.");
                    await post(test.actor, name, "<p>" + explanation + "</p>", message);
                }
                return;
            }
            const context = {
                actor: test.actor,
                target: activation.target ? await fromUuid(activation.target) : undefined,
                weapon: activation.weapon ? await fromUuid(activation.weapon) : undefined,
                targets: activation.targets ? (await Promise.all(activation.targets.map(uuid => fromUuid(uuid)))).filter(Boolean) : undefined,
                targetSpeaker: activation.targetSpeaker,
                message: game.messages.get(activation.attackMessage) ?? message
            };
            if ((["eternal", "hand"].includes(id) && !context.target) ||
                (["dagger", "sting", "hidden"].includes(id) && !context.weapon) || (id === "cry" && !context.targets?.length)) {
                ui.notifications.warn(t("The Gift’s target or weapon is no longer available.",
                    "Cel lub broń potrzebne do tego daru są już niedostępne."));
                return;
            }
            if (id === "eternal" && context.target.effects.some(effect => effect.getFlag(ID, "khaineClaim"))) return;
            await markDarkYenlui(test.actor, context.message);
            if (await applyGift(id, name, context)) await first.setFlag(ID, "giftResolved", true);
            return true;
        } finally {
            resolving.delete(first.id);
        }
    }

    async function useGift(talent, context) {
        const actor = talent?.actor;
        if (!actor?.isOwner || pending.has(actor.uuid)) return;
        pending.add(actor.uuid);
        try {
            const choice = await chooseUse(talent, context ?? { actor });
            const gift = giftsOf(talent).find(([id]) => id === choice?.gift);
            if (!gift) return;
            const [id, name] = gift;
            if (id === "eternal" && !choice.killed) return ui.notifications.warn(t("Eternal Torment requires a killing blow.",
                "Eternal Torment wymaga zabójczego ciosu."));
            const prepared = await prepareTargets(id, { actor, ...context });
            if (!prepared?.actor) return;
            if (choice.use === "fortune") {
                if (fortune(actor) < 1) return ui.notifications.warn(t("No Fortune left.", "Brak Fortune."));
                await changeFortune(actor, -1);
            } else {
                const test = await actor.setupCharacteristic("ws", { skipTargets: true, appendTitle: " — " + name,
                    fields: { difficulty: "challenging", slBonus: choice.killed ? 2 : 0 } }, CANCEL_TEST);
                if (!test) return;
                test.context.templeGift = {
                    gift: id, user: game.user.id, target: prepared.target?.uuid, weapon: prepared.weapon?.uuid,
                    targets: prepared.targets?.map(target => target.uuid), targetSpeaker: prepared.targetSpeaker,
                    attackMessage: prepared.message?.id
                };
                await test.roll();
                return resolveTestGift(test.message);
            }
            await markDarkYenlui(actor, prepared.message);
            await applyGift(id, name, prepared);
            return true;
        } finally {
            pending.delete(actor.uuid);
        }
    }

    async function applyGift(id, name, { actor, targets, target, weapon, targetSpeaker, message }) {
        if (id === "cry") {
            for (const enemy of targets) await immediate(enemy, name, actor, { source: actor.name }, "giftTerror");
        } else if (id === "hand") {
            const check = await actor.setupSkill("Perform (Dancing)", { skipTargets: true, appendTitle: " — " + name }, CANCEL_TEST);
            if (!check) return;
            await check.roll();
            await immediate(target, name, actor, { sourceTest: check.message.id }, "giftDefence");
        } else if (id === "hidden") {
            const targetToken = targetSpeaker && game.scenes.get(targetSpeaker.scene)?.tokens.get(targetSpeaker.token)?.object;
            const test = await actor.setupWeapon(weapon, { appendTitle: " — " + name,
                ...(targetToken ? { targets: [targetToken] } : {}) }, CANCEL_TEST);
            if (!test) return;
            await test.roll();
        } else if (id === "eternal") {
            await target.applyEffect({ effectData: [{
                name, img: ICON, transfer: false, origin: actor.uuid, flags: { [ID]: { khaineClaim: true } },
                statuses: [CLAIM_STATUS],
                description: "<p>Ciała nie można ożywić nekromancją ani nawiązać magicznego kontaktu z duszą zabitego.</p>",
                system: { transferData: { type: "document", documentType: "Actor" } }
            }] });
            await changeFortune(actor, 1);
            await post(actor, name, "<p>" + esc(target.name) + " · +1 Fortune</p>", message);
        } else {
            await createTimed(actor, id, name, id === "dagger" || id === "sting" ? weapon : undefined);
            const keyedToWeapon = (id === "dagger" || id === "sting") && weapon;
            await post(actor, name, "<p>" + esc(actor.name) + (keyedToWeapon ? " · " + esc(weapon.name) : "") + "</p>", message);
        }
        return true;
    }

    return { configureGifts, useGift, giftTerror, giftDefence, giftWeapon, giftPoison, testGiftBonus };
}
