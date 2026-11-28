import { extendPreparation, ID } from "./settings.mjs";

const REPOSITORY = "Dakuseiba/wfrp4e-temple-of-spite";
const BRANCH = "main";
const ROOT = "modules/" + ID + "/assets/";
const RAW = "https://raw.githubusercontent.com/" + REPOSITORY + "/" + BRANCH + "/assets/";
const TREE = "https://api.github.com/repos/" + REPOSITORY + "/git/trees/" + BRANCH + "?recursive=1";
const journalArt = /\bsrc=(["'])([^"']+)\1/g;

// Fetch the list once per client. A missing branch, blocked endpoint, or
// unpublished asset leaves Foundry's portable, packaged path in use.
async function publishedAssets() {
    try {
        const response = await fetch(TREE, { signal: AbortSignal.timeout(1800) });
        if (!response.ok) return new Set();
        const { tree } = await response.json();
        return new Set(tree.filter(file => file.type === "blob" && file.path.startsWith("assets/"))
            .map(file => file.path.slice("assets/".length)));
    } catch {
        return new Set();
    }
}

let published = new Set();
// Keep module initialization independent of the external asset host.
const assetCheck = publishedAssets().then(paths => { published = paths; });

export function art(path) {
    if (!published.size) return path;
    const local = path?.replace(/^\//, "");
    if (!local?.startsWith(ROOT)) return path;
    const name = local.slice(ROOT.length);
    return published.has(name) ? RAW + name.split("/").map(encodeURIComponent).join("/") : local;
}

export function installAssets() {
    const image = document => { document.img = art(document.img); };
    const updates = {
        Actor: actor => {
            image(actor);
            actor.prototypeToken.texture.src = art(actor.prototypeToken.texture.src);
        },
        Item: image,
        ActiveEffect: image,
        Token: token => { token.texture.src = art(token.texture.src); },
        Scene: scene => {
            scene.background.src = art(scene.background.src);
            scene.thumb = art(scene.thumb);
        },
        JournalEntryPage: page => {
            page.src = art(page.src);
            if (page.text.content?.includes(ROOT)) {
                page.text.content = page.text.content.replace(journalArt,
                    (_match, quote, path) => "src=" + quote + art(path) + quote);
            }
        }
    };
    for (const [kind, update] of Object.entries(updates)) {
        extendPreparation(kind, document => { if (published.size) update(document); });
    }
    Hooks.once("ready", async () => {
        await assetCheck;
        if (!published.size) return;

        function updateLoaded(document) {
            updates[document.documentName]?.(document);
            for (const [, child] of document.traverseEmbeddedDocuments()) {
                updates[child.documentName]?.(child);
            }
        }
        for (const collection of [game.actors, game.items, game.scenes, game.journal]) {
            for (const document of collection) updateLoaded(document);
        }
        for (const pack of game.packs) {
            if (pack.metadata.packageName !== ID) continue;
            pack.metadata.banner = art(pack.metadata.banner);
            for (const document of pack) updateLoaded(document);
        }
    });
}
