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

const published = await publishedAssets();

export function art(path) {
    const local = path?.replace(/^\//, "");
    if (!local?.startsWith(ROOT)) return path;
    const name = local.slice(ROOT.length);
    return published.has(name) ? RAW + name.split("/").map(encodeURIComponent).join("/") : local;
}

export function installAssets() {
    if (!published.size) return;
    for (const kind of ["Actor", "Item", "ActiveEffect"]) {
        extendPreparation(kind, document => { document.img = art(document.img); });
    }
    extendPreparation("Actor", actor => {
        actor.prototypeToken.texture.src = art(actor.prototypeToken.texture.src);
    });
    extendPreparation("Token", token => { token.texture.src = art(token.texture.src); });
    extendPreparation("Scene", scene => {
        scene.background.src = art(scene.background.src);
        scene.thumb = art(scene.thumb);
    });
    extendPreparation("JournalEntryPage", page => {
        page.src = art(page.src);
        page.text.content = page.text.content?.replace(journalArt, (_match, quote, path) => "src=" + quote + art(path) + quote);
    });
    Hooks.once("ready", () => {
        for (const pack of game.packs) {
            if (pack.metadata.packageName === ID) pack.metadata.banner = art(pack.metadata.banner);
        }
    });
}
