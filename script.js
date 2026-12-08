
"use strict";
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const MODEL_URL = "https://cdn.jsdelivr.net/gh/justadudewhohacks/face-api.js@0.22.2/weights";
const uid = () => Math.random().toString(36).slice(2) + Date.now().toString(36);

function toast(msg) {
    const t = $("#toast"); t.textContent = msg; t.classList.add("show");
    clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove("show"), 2800);
}

/* ---------------- IndexedDB ---------------- */
let db;
function openDB() {
    return new Promise((res, rej) => {
        const r = indexedDB.open("pixsendra", 1);
        r.onupgradeneeded = () => {
            const d = r.result;
            d.createObjectStore("events", { keyPath: "id" });
            d.createObjectStore("photos", { keyPath: "id" }).createIndex("eventId", "eventId");
        };
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
    });
}
function run(store, mode, fn) {
    return new Promise((res, rej) => {
        const t = db.transaction(store, mode);
        const req = fn(t.objectStore(store));
        t.oncomplete = () => res(req ? req.result : undefined);
        t.onerror = () => rej(t.error);
        t.onabort = () => rej(t.error);
    });
}
const putRec = (s, o) => run(s, "readwrite", (st) => st.put(o));
const delRec = (s, id) => run(s, "readwrite", (st) => st.delete(id));
const allEvents = () => run("events", "readonly", (st) => st.getAll());
const photosOf = (eid) => run("photos", "readonly", (st) => st.index("eventId").getAll(eid));

/* ---------------- Face engine ---------------- */
let enginePromise = null;
function loadEngine() {
    if (enginePromise) return enginePromise;
    const banner = $("#engineBanner");
    banner.className = "banner"; banner.hidden = false; banner.textContent = "Loading face recognition engine (first time only)...";
    enginePromise = (async () => {
        if (typeof faceapi === "undefined") throw new Error("Could not load the face engine. Check your internet connection and reload.");
        await Promise.all([
            faceapi.nets.tinyFaceDetector.loadFromUri(MODEL_URL),
            faceapi.nets.faceLandmark68Net.loadFromUri(MODEL_URL),
            faceapi.nets.faceRecognitionNet.loadFromUri(MODEL_URL),
        ]);
        banner.hidden = true;
    })().catch((e) => {
        enginePromise = null;
        banner.className = "banner err"; banner.hidden = false; banner.textContent = e.message || "Face engine failed to load.";
        throw e;
    });
    return enginePromise;
}

async function toCanvas(blob, maxSide) {
    let bmp;
    try { bmp = await createImageBitmap(blob, { imageOrientation: "from-image" }); }
    catch (e) { bmp = await createImageBitmap(blob); }
    const k = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
    const c = document.createElement("canvas");
    c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
    if (bmp.close) bmp.close();
    return c;
}
const canvasBlob = (c, q) => new Promise((r) => c.toBlob(r, "image/jpeg", q));

async function detectAll(source) {
    const opts = new faceapi.TinyFaceDetectorOptions({ inputSize: 608, scoreThreshold: 0.4 });
    const res = await faceapi.detectAllFaces(source, opts).withFaceLandmarks().withFaceDescriptors();
    return res;
}

/* ---------------- Navigation ---------------- */
let currentEvent = null;
function show(id) {
    document.querySelectorAll("main > section").forEach((s) => s.classList.toggle("active", s.id === id));
    if (id !== "client") stopCam();
    window.scrollTo(0, 0);
}
document.addEventListener("click", (e) => {
    const b = e.target.closest("[data-go]");
    if (!b) return;
    const go = b.dataset.go;
    if (go === "photographer") { renderEvents(); show("photographer"); }
    else if (go === "client") { openClient(); }
    else show("home");
});

/* ---------------- Photographer: events ---------------- */
async function renderEvents() {
    const list = $("#eventList");
    const evs = (await allEvents()).sort((a, b) => b.created - a.created);
    if (!evs.length) { list.innerHTML = '<p class="muted">No events yet. Create your first event above.</p>'; return; }
    const counts = await Promise.all(evs.map(async (e) => (await photosOf(e.id)).length));
    list.innerHTML = "";
    evs.forEach((e, i) => {
        const d = document.createElement("div");
        d.className = "event";
        d.innerHTML = `<h3>${esc(e.name)}</h3><div class="muted small">${counts[i]} photos · ${new Date(e.created).toLocaleDateString()}</div>`;
        d.onclick = () => openEvent(e);
        list.appendChild(d);
    });
}
$("#newEvent").onsubmit = async (ev) => {
    ev.preventDefault();
    const name = $("#eventName").value.trim();
    if (!name) return;
    const e = { id: uid(), name, created: Date.now() };
    await putRec("events", e);
    $("#eventName").value = "";
    openEvent(e);
};

/* ---------------- Photographer: event view ---------------- */
let thumbUrls = [];
function freeThumbs() { thumbUrls.forEach(URL.revokeObjectURL); thumbUrls = []; }
async function openEvent(e) {
    currentEvent = e;
    $("#evTitle").textContent = e.name;
    show("eventView");
    await renderEventPhotos();
}
async function renderEventPhotos() {
    freeThumbs();
    const photos = (await photosOf(currentEvent.id)).sort((a, b) => a.added - b.added);
    const faces = photos.reduce((n, p) => n + p.descriptors.length, 0);
    $("#evStats").textContent = `${photos.length} photos · ${faces} faces detected`;
    const g = $("#evGrid"); g.innerHTML = "";
    photos.forEach((p) => {
        const url = URL.createObjectURL(p.thumb); thumbUrls.push(url);
        const d = document.createElement("div");
        d.className = "thumb";
        d.innerHTML = `<img src="${url}" alt="${esc(p.name)}" loading="lazy">
      <span class="tag">${p.descriptors.length} ${p.descriptors.length === 1 ? "face" : "faces"}</span>
      <button class="xbtn" title="Remove photo">&times;</button>`;
        d.querySelector(".xbtn").onclick = async (ev) => {
            ev.stopPropagation();
            if (!confirm("Remove this photo?")) return;
            await delRec("photos", p.id); renderEventPhotos();
        };
        g.appendChild(d);
    });
}
$("#backEvents").onclick = () => { freeThumbs(); renderEvents(); show("photographer"); };
$("#previewGuest").onclick = () => openClient(currentEvent);
$("#delEvent").onclick = async () => {
    if (!confirm(`Delete "${currentEvent.name}" and all its photos?`)) return;
    const ps = await photosOf(currentEvent.id);
    for (const p of ps) await delRec("photos", p.id);
    await delRec("events", currentEvent.id);
    freeThumbs(); renderEvents(); show("photographer");
};

/* upload + scan */
let cancelUpload = false;
$("#upCancel").onclick = () => { cancelUpload = true; };
const drop = $("#drop");
["dragenter", "dragover"].forEach((n) => drop.addEventListener(n, (e) => { e.preventDefault(); drop.classList.add("over"); }));
["dragleave", "drop"].forEach((n) => drop.addEventListener(n, (e) => { e.preventDefault(); drop.classList.remove("over"); }));
drop.addEventListener("drop", (e) => handleFiles(e.dataTransfer.files));
$("#fileIn").onchange = (e) => { handleFiles(e.target.files); e.target.value = ""; };

async function handleFiles(fileList) {
    const files = [...fileList].filter((f) => f.type.startsWith("image/"));
    if (!files.length) return toast("Please choose image files.");
    try { await loadEngine(); } catch (e) { return toast("Face engine not available."); }
    cancelUpload = false;
    $("#upInfo").hidden = false;
    let done = 0, facesTotal = 0;
    for (const f of files) {
        if (cancelUpload) break;
        $("#upText").textContent = `Scanning photo ${done + 1} of ${files.length}: ${f.name}`;
        $("#upBar").style.width = (done / files.length) * 100 + "%";
        try {
            const big = await toCanvas(f, 1280);
            const thumbC = await toCanvas(f, 480);
            const found = await detectAll(big);
            const rec = {
                id: uid(), eventId: currentEvent.id, name: f.name, added: Date.now() + done,
                blob: f, thumb: await canvasBlob(thumbC, 0.8),
                descriptors: found.map((r) => Array.from(r.descriptor)),
            };
            facesTotal += rec.descriptors.length;
            await putRec("photos", rec);
        } catch (err) { console.error(err); toast("Skipped " + f.name); }
        done++;
        await new Promise((r) => setTimeout(r));
    }
    $("#upBar").style.width = "100%";
    setTimeout(() => { $("#upInfo").hidden = true; $("#upBar").style.width = "0"; }, 700);
    toast(`${done} photos added · ${facesTotal} faces found`);
    renderEventPhotos();
}

/* ---------------- Client ---------------- */
let clientEvent = null, clientPhotos = [], myDescriptor = null, matches = [];
let stream = null, liveTimer = null;

async function openClient(preset) {
    show("client");
    stopCam(); resetScanUI();
    $("#pickStep").hidden = false; $("#scanStep").hidden = true; $("#resultStep").hidden = true;
    if (preset) return chooseEvent(preset);
    const evs = (await allEvents()).sort((a, b) => b.created - a.created);
    const list = $("#clientEvents"); list.innerHTML = "";
    if (!evs.length) { list.innerHTML = '<p class="muted">No events available yet. Ask your photographer to upload the photos.</p>'; return; }
    const counts = await Promise.all(evs.map(async (e) => (await photosOf(e.id)).length));
    evs.forEach((e, i) => {
        const d = document.createElement("div");
        d.className = "event";
        d.innerHTML = `<h3>${esc(e.name)}</h3><div class="muted small">${counts[i]} photos</div>`;
        d.onclick = () => chooseEvent(e);
        list.appendChild(d);
    });
    if (evs.length === 1) chooseEvent(evs[0]);
}
async function chooseEvent(e) {
    clientEvent = e;
    clientPhotos = await photosOf(e.id);
    if (!clientPhotos.length) { toast("This event has no photos yet."); return; }
    $("#scanTitle").textContent = e.name;
    $("#pickStep").hidden = true; $("#scanStep").hidden = false; $("#resultStep").hidden = true;
    loadEngine().catch(() => { });
}
$("#backPick").onclick = () => openClient();
$("#scanAgain").onclick = () => { $("#resultStep").hidden = true; $("#scanStep").hidden = false; resetScanUI(); };

function resetScanUI() {
    $("#video").hidden = true; $("#oval").hidden = true; $("#camStatus").hidden = true;
    $("#selfiePrev").hidden = true; $("#camPh").hidden = false;
    $("#scanBtn").hidden = true; $("#startCam").hidden = false; $("#cam").classList.remove("ok");
}
function setStatus(t) { const s = $("#camStatus"); s.hidden = !t; s.textContent = t || ""; }

async function startCam() {
    try { await loadEngine(); } catch (e) { return toast("Face engine not available."); }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia)
        return toast("Camera not supported here. Use 'Upload a selfie' instead.");
    try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user", width: { ideal: 720 } }, audio: false });
    } catch (e) { return toast("Camera permission denied. You can upload a selfie instead."); }
    const v = $("#video"); v.srcObject = stream; await v.play();
    v.hidden = false; $("#oval").hidden = false; $("#camPh").hidden = true; $("#selfiePrev").hidden = true;
    $("#startCam").hidden = true; $("#scanBtn").hidden = false;
    setStatus("Looking for your face...");
    live();
}
function live() {
    clearTimeout(liveTimer);
    if (!stream) return;
    liveTimer = setTimeout(async () => {
        if (!stream) return;
        try {
            const d = await faceapi.detectSingleFace($("#video"), new faceapi.TinyFaceDetectorOptions({ inputSize: 224, scoreThreshold: 0.5 }));
            $("#cam").classList.toggle("ok", !!d);
            setStatus(d ? "Face found. Press Scan my face" : "Looking for your face...");
        } catch (e) { }
        live();
    }, 450);
}
function stopCam() {
    clearTimeout(liveTimer); liveTimer = null;
    if (stream) { stream.getTracks().forEach((t) => t.stop()); stream = null; }
}
$("#startCam").onclick = startCam;

function averageDesc(list) {
    const out = new Float32Array(128);
    list.forEach((d) => { for (let i = 0; i < 128; i++) out[i] += d[i] / list.length; });
    return out;
}
$("#scanBtn").onclick = async () => {
    const btn = $("#scanBtn"); btn.disabled = true;
    try {
        setStatus("Hold still...");
        const samples = [];
        for (let i = 0; i < 3; i++) {
            const r = await faceapi.detectSingleFace($("#video"), new faceapi.TinyFaceDetectorOptions({ inputSize: 416, scoreThreshold: 0.5 }))
                .withFaceLandmarks().withFaceDescriptor();
            if (r) samples.push(r.descriptor);
            await new Promise((r) => setTimeout(r, 250));
        }
        if (!samples.length) { setStatus("No face found. Try again."); toast("No face detected. Face the light and try again."); return; }
        myDescriptor = averageDesc(samples);
        stopCam();
        findMatches();
    } catch (e) { console.error(e); toast("Scan failed. Please try again."); }
    finally { btn.disabled = false; }
};

$("#selfieIn").onchange = async (e) => {
    const f = e.target.files[0]; e.target.value = "";
    if (!f) return;
    try { await loadEngine(); } catch (er) { return toast("Face engine not available."); }
    stopCam();
    const prev = $("#selfiePrev");
    prev.src = URL.createObjectURL(f); prev.hidden = false;
    $("#video").hidden = true; $("#oval").hidden = true; $("#camPh").hidden = true; $("#scanBtn").hidden = true; $("#startCam").hidden = false;
    setStatus("Scanning your selfie...");
    try {
        const c = await toCanvas(f, 1024);
        const found = await detectAll(c);
        if (!found.length) { setStatus("No face found in this photo."); return toast("No face found. Try a clearer selfie."); }
        found.sort((a, b) => b.detection.box.area - a.detection.box.area);
        myDescriptor = found[0].descriptor;
        setStatus("");
        findMatches();
    } catch (er) { console.error(er); toast("Could not read that photo."); }
};

/* matching */
function findMatches() {
    const thr = parseFloat($("#thr").value);
    matches = clientPhotos.map((p) => {
        let best = 9;
        for (const d of p.descriptors) {
            const dist = faceapi.euclideanDistance(myDescriptor, d);
            if (dist < best) best = dist;
        }
        return { p, dist: best };
    }).sort((a, b) => a.dist - b.dist);
    $("#scanStep").hidden = true; $("#resultStep").hidden = false;
    renderResults(thr);
}
$("#thr").oninput = () => { if (myDescriptor) renderResults(parseFloat($("#thr").value)); };

let selected = new Set(), shown = [];
function renderResults(thr) {
    freeThumbs();
    shown = matches.filter((m) => m.dist <= thr);
    selected = new Set([...selected].filter((id) => shown.some((m) => m.p.id === id)));
    $("#resCount").textContent = `${shown.length} of ${clientPhotos.length} photos`;
    $("#resEmpty").hidden = shown.length > 0;
    const g = $("#resGrid"); g.innerHTML = "";
    shown.forEach((m, i) => {
        const url = URL.createObjectURL(m.p.thumb); thumbUrls.push(url);
        const d = document.createElement("div");
        d.className = "thumb" + (selected.has(m.p.id) ? " sel" : "");
        d.innerHTML = `<img src="${url}" alt="${esc(m.p.name)}" loading="lazy">
      <input type="checkbox" class="chk" ${selected.has(m.p.id) ? "checked" : ""} title="Select">`;
        d.onclick = () => openLb(i);
        d.querySelector(".chk").onclick = (e) => {
            e.stopPropagation();
            e.target.checked ? selected.add(m.p.id) : selected.delete(m.p.id);
            d.classList.toggle("sel", e.target.checked); updateSel();
        };
        g.appendChild(d);
    });
    updateSel();
}
function updateSel() {
    const n = selected.size;
    $("#resSel").textContent = n ? `${n} selected` : "Tick photos to pick specific ones";
    $("#dlSel").textContent = n ? `Download selected (${n})` : "Download all";
    $("#dlSel").disabled = !shown.length;
}
function saveBlob(blob, name) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
$("#dlSel").onclick = async () => {
    const list = shown.filter((m) => !selected.size || selected.has(m.p.id));
    if (!list.length) return;
    if (list.length === 1) return saveBlob(list[0].p.blob, list[0].p.name);
    if (typeof JSZip === "undefined") { list.forEach((m) => saveBlob(m.p.blob, m.p.name)); return; }
    toast("Preparing zip...");
    const zip = new JSZip(), used = {};
    list.forEach((m) => {
        let n = m.p.name; used[n] = (used[n] || 0) + 1;
        if (used[n] > 1) n = n.replace(/(\.\w+)?$/, `_${used[n]}$1`);
        zip.file(n, m.p.blob);
    });
    const out = await zip.generateAsync({ type: "blob", compression: "STORE" });
    saveBlob(out, (clientEvent.name || "photos").replace(/[^\w\-]+/g, "_") + "_my_photos.zip");
};

/* lightbox */
let lbIdx = 0, lbUrl = null;
function lbShow() {
    if (lbUrl) URL.revokeObjectURL(lbUrl);
    lbUrl = URL.createObjectURL(shown[lbIdx].p.blob);
    $("#lbImg").src = lbUrl;
}
function openLb(i) { lbIdx = i; $("#lb").classList.add("open"); lbShow(); }
function closeLb() { $("#lb").classList.remove("open"); if (lbUrl) { URL.revokeObjectURL(lbUrl); lbUrl = null; } }
function lbStep(n) { lbIdx = (lbIdx + n + shown.length) % shown.length; lbShow(); }
$("#lbClose").onclick = closeLb;
$("#lbPrev").onclick = () => lbStep(-1);
$("#lbNext").onclick = () => lbStep(1);
$("#lbDl").onclick = () => saveBlob(shown[lbIdx].p.blob, shown[lbIdx].p.name);
document.addEventListener("keydown", (e) => {
    if (!$("#lb").classList.contains("open")) return;
    if (e.key === "Escape") closeLb();
    if (e.key === "ArrowLeft") lbStep(-1);
    if (e.key === "ArrowRight") lbStep(1);
});

/* init */
openDB().then((d) => { db = d; }).catch(() => toast("Storage is blocked in this browser."));
