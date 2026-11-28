import { ID, t } from "./settings.mjs";

const DARK_MAGIC_ICON = "modules/" + ID + "/assets/dark-magic.webp";
const PACTS = [
    { key: "hekarti", name: "Hekarti", effects: [["spite", "Spiteful Conjuration"], ["syphon", "Syphon Harm"]] },
    { key: "slaanesh", name: "Daemon of Slaanesh", effects: [["desire", "Object of Desire"]] },
    { key: "tzeentch", name: "Daemon of Tzeentch", effects: [["warp", "Reality Warp"]] },
    { key: "unaligned", name: "Unaligned Daemon", effects: [["infernal", "Infernal Influence"]] }
];
const applyTitle = () => t("Apply Soul Pact", "Zastosuj pakt duszy");
const esc = value => foundry.utils.escapeHTML(String(value ?? ""));
const getTalent = actor => actor?.items.find(item => item.type === "talent" && /^Soul Pact(?:\s*\(.+\))?$/i.test(item.name));
const pactRank = talent => Math.min(PACTS.length, Math.max(1, Number(talent?.system.advances.value) || 1));

function knownPacts(talent) {
    const defaults = talent.actor.getFlag(ID, "pactDefaults") ??
        PACTS.filter(pact => talent.name.toLowerCase().includes("(" + pact.name.toLowerCase() + ")")).map(pact => pact.key);
    const selected = new Set(talent.getFlag(ID, "soulPacts") ?? defaults);
    return PACTS.filter(pact => selected.has(pact.key)).slice(0, pactRank(talent));
}

export async function configureSoulPacts(talent) {
    if (!talent?.actor || !talent.isOwner) return false;
    const rank = pactRank(talent);
    const selected = knownPacts(talent);
    const options = PACTS.map(pact => '<label><input type="checkbox" name="pact" value="' + pact.key + '"' +
        (selected.includes(pact) ? " checked" : "") + '> ' + pact.name + '</label>').join("");
    const choice = await foundry.applications.api.DialogV2.wait({
        window: { title: "Soul Pact" },
        content: '<p>' + t("Choose up to " + rank + " pact(s) allowed by your talent rank.",
            "Wybierz pakty odpowiadające poziomowi talentu. Maksymalnie " + rank + ".") +
            '</p><div class="form-group stacked">' + options + '</div>',
        buttons: [{ action: "save", label: t("Save", "Zapisz"), default: true,
            callback: (_event, button) => new FormData(button.form).getAll("pact") }],
        rejectClose: false
    });
    if (!choice) return false;
    if (choice.length > rank) {
        ui.notifications.warn(t("You can select up to " + rank + " pact(s).", "Możesz wybrać maksymalnie " + rank + " pakty."));
        return false;
    }
    await talent.setFlag(ID, "soulPacts", choice);
    return true;
}

function dealtDamage(html) {
    const template = document.createElement("template");
    template.innerHTML = html;
    const breakdown = template.content.querySelector(".applied-breakdown");
    if (!breakdown || breakdown.closest("[style*='line-through']")) return false;
    return Number(breakdown.textContent.match(/^\s*:\s*(\d+)/)?.[1]) > 0;
}

function eligible(message, usesLore) {
    if (message.type !== "magic") return;
    const cast = game.messages.get(message.system.sourceData.test);
    if (!cast || !cast.isContentVisible) return;
    const test = cast.system.test;
    if (test?.result.castOutcome !== "success" || !(Number(test.result.slOver) >= 3) || !usesLore(test.item)) return;
    const talent = getTalent(test.actor);
    if (!talent) return;

    const injured = message.system.targetSpeakers.flatMap(speaker => {
        const damage = message.system.damageApplied[speaker.token];
        const token = game.scenes.get(speaker.scene)?.tokens.get(speaker.token);
        return damage && token?.actor && dealtDamage(damage) ? [token] : [];
    });
    const manual = test.item.name === "Arnzipal’s Black Horror";
    return injured.length || manual ? { cast, test, talent, injured, manual } : undefined;
}

function currentTargets() {
    return [...new Map(Array.from(game.user.targets).filter(token => token.actor)
        .map(token => [token.actor.uuid, token])).values()];
}

function nearbyTargets(cast, test) {
    const token = canvas.tokens?.get(cast.speaker.token) ?? test.actor.getActiveTokens().find(token => token.scene?.id === canvas.scene?.id);
    if (!canvas.ready || !token) return [];
    const distance = test.actor.characteristics.wp.bonus;
    return currentTargets().filter(target => target.id !== token.id && target.document.parent.id === canvas.scene.id &&
        canvas.grid.measurePath([token.center, target.center]).distance <= distance);
}

function duration(rounds, nextRound = false) {
    const combat = game.combat;
    return combat?.started
        ? { rounds, combat: combat.id, startRound: combat.round, startTurn: nextRound ? 0 : combat.turn }
        : { seconds: rounds * (CONFIG.time.roundTime ?? 6), startTime: game.time.worldTime };
}

function pactEffect(name, actor, rounds, scripts, description, options = {}) {
    return {
        name, description, img: DARK_MAGIC_ICON, origin: actor.uuid, transfer: false,
        duration: duration(rounds, options.nextRound),
        flags: { [ID]: { timedPact: { power: options.nextRound ? "infernal" : "desire",
            expiresAt: game.time.worldTime + rounds * (CONFIG.time.roundTime ?? 6) } } },
        system: {
            scriptData: scripts,
            transferData: { type: "document", documentType: "Actor", avoidTest: options.avoidTest }
        }
    };
}

async function coolTest(actor) {
    const test = await actor.setupSkill(game.i18n.localize("NAME.Cool"), {
        appendTitle: " — Object of Desire", skipTargets: true, fields: { difficulty: "hard" }
    });
    if (!test) return;
    await test.roll();
    return test;
}

export async function resistPact(effect) {
    if (!effect?.actor?.isOwner || !effect.active || expiredPact(effect)) return;
    if ((await coolTest(effect.actor))?.failed) await effect.actor.addCondition("surprised");
}

function expiredPact(effect) {
    const timing = effect.getFlag(ID, "timedPact");
    const { combat, startRound, startTurn, rounds } = effect.duration;
    const encounter = combat && game.combats.get(combat);
    if (encounter?.started) {
        const endRound = startRound + rounds;
        return encounter.round > endRound || (encounter.round === endRound && encounter.turn >= startTurn);
    }
    return Boolean(combat && timing.power === "infernal") || game.time.worldTime >= timing.expiresAt;
}

function trackTimedPacts() {
    const active = new Set();
    const watch = effect => {
        if (game.user.isGM && effect.getFlag(ID, "timedPact")) active.add(effect.uuid);
    };
    async function expire() {
        if (game.users.activeGM?.id !== game.user.id) return;
        for (const uuid of active) {
            const effect = fromUuidSync(uuid);
            if (!effect) active.delete(uuid);
            else if (expiredPact(effect)) {
                active.delete(uuid);
                try {
                    await effect.delete();
                } catch (error) {
                    active.add(uuid);
                    console.error(ID, error);
                }
            }
        }
    }
    Hooks.on("createActiveEffect", watch);
    Hooks.on("deleteActiveEffect", effect => active.delete(effect.uuid));
    Hooks.once("ready", () => {
        if (!game.user.isGM) return;
        for (const actor of game.actors) for (const effect of actor.effects) watch(effect);
        for (const scene of game.scenes) {
            for (const token of scene.tokens) {
                if (!token.actorLink) for (const effect of token.actor?.effects ?? []) watch(effect);
            }
        }
        void expire();
    });
    for (const event of ["updateCombat", "deleteCombat", "updateWorldTime"]) Hooks.on(event, () => void expire());
}

function objectOfDesire(caster, rounds) {
    return pactEffect("Object of Desire", caster, rounds, [{
        label: "Resist Object of Desire", trigger: "manual",
        script: "await game.modules.get('" + ID + "').api.resistPact(this.effect);"
    }], "<p>" + t("Before each hostile action against " + esc(caster.name) +
        ", make a Hard (−20) Cool Test. On a failure, gain Surprised.",
        "Przed każdą wrogą akcją wobec " + esc(caster.name) +
        " wykonaj Hard (−20) Cool Test. Przy porażce otrzymujesz Surprised.") + "</p>", {
        avoidTest: { value: "custom", prevention: true, skill: game.i18n.localize("NAME.Cool"), difficulty: "hard" }
    });
}

function infernalInfluence(caster) {
    return pactEffect("Infernal Influence · Daemonic (8+)", caster, 1, [{
        label: "Daemonic Ward", trigger: "prepareData",
        script: "const ward = this.actor.system.status.ward; ward.value = ward.value > 0 ? Math.min(ward.value, 8) : 8;"
    }, {
        label: "Magical Attacks", trigger: "prepareItem",
        script: "if ((args.item.type === 'weapon' || args.item.system.attackType) && !args.item.isMagical) args.item.system.qualities.value.push({ name: 'magical' });"
    }], "<p>" + t("Until the start of the next Round, gain Daemonic (8+). Your attacks are Magical.",
        "Do początku następnej rundy zyskujesz Daemonic (8+). Twoje ataki są Magical.") + "</p>", { nextRound: true });
}

async function choosePower(talent) {
    const powers = knownPacts(talent).flatMap(pact => pact.effects);
    if (!powers.length) {
        ui.notifications.warn(t("Record your pacts on the Soul Pact talent first.",
            "Najpierw zapisz posiadane pakty na talencie Soul Pact."));
        return;
    }
    const options = powers.map(([key, name]) => '<option value="' + key + '">' + name + '</option>').join("");
    return foundry.applications.api.DialogV2.wait({
        window: { title: applyTitle() }, content: '<select name="power">' + options + '</select>',
        buttons: [
            { action: "apply", label: t("Apply", "Zastosuj"), default: true, callback: (_event, button) => new FormData(button.form).get("power") },
            { action: "cancel", label: t("Cancel", "Anuluj"), callback: () => false }
        ],
        rejectClose: false
    });
}

function report(cast, name, body = "", roll) {
    return ChatMessage.create({
        speaker: cast.speaker, whisper: cast.whisper, blind: cast.blind,
        content: "<p><strong>" + name + "</strong></p>" + body,
        ...(roll ? { rolls: [roll] } : {})
    });
}

export function installSoulPacts({ usesLore, adjustCorruption, cancelMiscast }) {
    trackTimedPacts();
    const pending = new Set();
    const mayApply = (cast, test) => cast.isOwner && test.actor?.isOwner;
    Hooks.on("renderChatMessageHTML", (message, html) => {
        const data = eligible(message, usesLore);
        if (!data) return;
        const { cast, test, talent } = data;
        const container = html.querySelector(".message-content");
        if (!container) return;
        if (!mayApply(cast, test)) return;
        const button = document.createElement("button");
        button.type = "button";
        button.dataset.templeSoulPact = "";
        button.textContent = applyTitle();
        container.append(button);
        button.addEventListener("click", async () => {
            if (pending.has(cast.id)) return;
            button.disabled = true;
            pending.add(cast.id);
            try {
                const power = await choosePower(talent);
                if (!power) return;
                const fresh = eligible(message, usesLore);
                if (!fresh) return;
                const { injured, manual } = fresh;
                const targets = currentTargets();
                let wounded;
                let selected = [];
                if (manual) {
                    const confirmed = await foundry.applications.api.DialogV2.confirm({
                        window: { title: test.item.name },
                        content: "<p>" + t("Did this spell inflict Wounds after the Strength Test?",
                            "Czy zaklęcie zadało Wounds po rozliczeniu Strength Test?") + "</p>",
                        rejectClose: false
                    });
                    if (!confirmed) return;
                }
                if (power === "spite") {
                    const chosen = targets.filter(token => manual || injured.some(target => target.uuid === token.document.uuid));
                    wounded = chosen.length === 1 ? chosen[0].actor : !manual && !targets.length &&
                        injured.length === 1 ? injured[0].actor : null;
                    if (!wounded) return ui.notifications.warn(t("Target one of the characters wounded by the spell.",
                        "Oznacz jedną postać zranioną przez zaklęcie."));
                }
                if (power === "desire" || power === "warp") {
                    const count = power === "desire" ? 3 : 1;
                    selected = nearbyTargets(cast, test);
                    if (selected.length !== count || targets.length !== count) {
                        return ui.notifications.warn(t("Target " + count + " other character(s) within " +
                            test.actor.characteristics.wp.bonus + " yards of the caster on the scene.",
                            "Oznacz odpowiednią liczbę innych postaci (" + count + ") w promieniu " +
                            test.actor.characteristics.wp.bonus + " jardów od rzucającego na scenie."));
                    }
                }
                const name = PACTS.flatMap(pact => pact.effects).find(([key]) => key === power)[1];
                await apply(power, name, { cast, test: fresh.test, wounded, selected });
            } catch (error) {
                console.error(ID, error);
                ui.notifications.error(error.message);
            } finally {
                pending.delete(cast.id);
                button.disabled = false;
            }
        });
    });

    async function apply(power, name, { cast, test, wounded, selected }) {
        if (power === "spite") {
            const cn = Number(test.preData.itemData?.system.cn.value ?? test.item._source.system.cn.value);
            const result = await wounded.applyBasicDamage(cn, {
                damageType: game.wfrp4e.config.DAMAGE_TYPE.IGNORE_AP, loc: "body", suppressMsg: true
            });
            return report(cast, name, "<p>" + esc(wounded.name) + " · " + cn +
                t(" Damage · Body · Ignore AP", " obrażeń · Korpus · Pomija AP") + "</p>" + (result ?? ""));
        }
        if (power === "syphon") {
            if (!cast.getFlag(ID, "syphonHarm")) {
                if (test.result.templeCorruption) await adjustCorruption(test.actor, -test.result.templeCorruption);
                await cast.setFlag(ID, "syphonHarm", true);
                cancelMiscast(test.result);
                await test.renderRollCard();
                await cast.update(Object.fromEntries(["tables.-=miscast", "-=minormis", "-=majormis",
                    "-=catastrophicmis", "-=templeCorruption"].map(key => ["system.testData.result." + key, null])));
            }
            return report(cast, name, "<p>" + t("Miscast and Corruption gain from this casting test are cancelled.",
                "Anulowano Miscast i przyrost Corruption z tego Casting Test.") + "</p>");
        }
        if (power === "desire") {
            const roll = await new Roll("2d10").evaluate();
            for (const target of selected) {
                await target.actor.applyEffect({ effectData: [objectOfDesire(test.actor, roll.total)], messageId: cast.id });
            }
            return report(cast, name, "<p>" + selected.map(target => esc(target.name)).join(", ") +
                " · Hard (−20) Cool · " + roll.total + t(" rounds", " rund") + "</p>", roll);
        }
        if (power === "warp") {
            const table = game.wfrp4e.tables.findTable("minormis") ??
                await fromUuid("Compendium.wfrp4e-core.tables.RollTable.iPVwX0ul6lHVbKSX");
            if (!table) throw new Error("Minor Miscast Table");
            const { roll, results } = await table.roll();
            return report(cast, name, "<p>" + t("Apply the result to", "Zastosuj wynik do") +
                " <strong>" + esc(selected[0].name) + "</strong>.</p><p>" + esc(table.name) + " · " + roll.total + "</p>" +
                results.map(result => "<p><strong>" + esc(result.name) + "</strong></p>" + result.getChatText()).join(""), roll);
        }
        return test.actor.applyEffect({ effectData: [infernalInfluence(test.actor)], messageId: cast.id })
            .then(() => report(cast, name, "<p>Daemonic (8+)</p>"));
    }
}
