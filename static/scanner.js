
const scanner = new Html5Qrcode("reader");

const startButton = document.getElementById("startScanner");
const stopButton = document.getElementById("stopScanner");
const scanMessage = document.getElementById("scanMessage");

let scanning = false;
let processing = false;
let db;

const DB_NAME = "CampusPassOffline";
const STORE_PASSES = "passes";
const STORE_CHECKINS = "pendingCheckins";


function openDatabase() {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open(DB_NAME, 1);

        request.onupgradeneeded = event => {
            const database = event.target.result;

            if (!database.objectStoreNames.contains(STORE_PASSES)) {
                database.createObjectStore(STORE_PASSES, {
                    keyPath: "token"
                });
            }

            if (!database.objectStoreNames.contains(STORE_CHECKINS)) {
                database.createObjectStore(STORE_CHECKINS, {
                    keyPath: "checkin_uuid"
                });
            }
        };

        request.onsuccess = () => {
            db = request.result;
            resolve(db);
        };

        request.onerror = () => reject(request.error);
    });
}


function savePasses(passes) {
    return new Promise((resolve, reject) => {
        const transaction = db.transaction(STORE_PASSES, "readwrite");
        const store = transaction.objectStore(STORE_PASSES);

        store.clear();

        passes.forEach(pass => {
            if (pass.status === "unused") {
                store.put(pass);
            }
        });

        transaction.oncomplete = resolve;
        transaction.onerror = () => reject(transaction.error);
    });
}


function getLocalPass(token) {
    return new Promise((resolve, reject) => {
        const transaction = db.transaction(STORE_PASSES, "readonly");
        const request = transaction.objectStore(STORE_PASSES).get(token);

        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}


function updateLocalPass(token, status) {
    return new Promise((resolve, reject) => {
        const transaction = db.transaction(STORE_PASSES, "readwrite");
        const store = transaction.objectStore(STORE_PASSES);

        const request = store.get(token);

        request.onsuccess = () => {
            const pass = request.result;

            if (pass) {
                pass.status = status;
                store.put(pass);
            }
        };

        transaction.oncomplete = resolve;
        transaction.onerror = () => reject(transaction.error);
    });
}


function savePendingCheckin(record) {
    return new Promise((resolve, reject) => {
        const transaction = db.transaction(STORE_CHECKINS, "readwrite");

        transaction.objectStore(STORE_CHECKINS).add(record);

        transaction.oncomplete = resolve;
        transaction.onerror = () => reject(transaction.error);
    });
}


function getPendingCheckins() {
    return new Promise((resolve, reject) => {
        const transaction = db.transaction(STORE_CHECKINS, "readonly");
        const request = transaction.objectStore(STORE_CHECKINS).getAll();

        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}


function deletePendingCheckin(id) {
    return new Promise((resolve, reject) => {
        const transaction = db.transaction(STORE_CHECKINS, "readwrite");

        transaction.objectStore(STORE_CHECKINS).delete(id);

        transaction.oncomplete = resolve;
        transaction.onerror = () => reject(transaction.error);
    });
}


async function refreshPassCache() {
    if (!navigator.onLine) return;

    try {
        const response = await fetch("/api/offline-passes");

        if (!response.ok) {
            throw new Error("Could not download passes");
        }

        const passes = await response.json();

        await savePasses(passes);

        scanMessage.textContent =
            "Pass cache updated successfully.";

    } catch (error) {
        scanMessage.textContent =
            "Unable to update offline pass cache.";
    }
}


function showResult(title, message, name = "", id = "", workshop = "") {
    scanMessage.textContent = message;

    document.getElementById("studentResult").hidden = false;
    document.getElementById("resultTitle").textContent = title;
    document.getElementById("resultName").textContent = name;
    document.getElementById("resultId").textContent = id;
    document.getElementById("resultWorkshop").textContent = workshop;
}


async function onlineCheckin(token) {
    const response = await fetch("/api/checkin", {
        method: "POST",
        headers: {
            "Content-Type": "application/json"
        },
        body: JSON.stringify({
            token,
            checkin_uuid: crypto.randomUUID()
        })
    });

    const result = await response.json();

    if (!response.ok) {
        showResult("ENTRY REJECTED", result.error);
        return;
    }

    await updateLocalPass(token, "used");

    showResult(
        "ENTRY APPROVED",
        result.message,
        result.student_name,
        result.student_id,
        result.workshop
    );
}


async function offlineCheckin(token) {
    const pass = await getLocalPass(token);

    if (!pass) {
        showResult("ENTRY REJECTED", "Pass not found in offline cache.");
        return;
    }

    if (pass.status !== "unused") {
        showResult("ENTRY REJECTED", "Pass already used.");
        return;
    }

    const checkinUUID = crypto.randomUUID();

    const record = {
        token,
        checkin_uuid: checkinUUID,
        checked_in_at: new Date().toISOString()
    };

    await savePendingCheckin(record);
    await updateLocalPass(token, "used");

    showResult(
        "ENTRY APPROVED - OFFLINE",
        "Saved locally. Waiting for synchronization.",
        pass.student_name,
        pass.student_id,
        pass.workshop
    );

    updatePendingCount();
}


async function syncPendingCheckins() {
    if (!navigator.onLine || !db) return;

    const records = await getPendingCheckins();

    if (!records.length) {
        updatePendingCount();
        return;
    }

    try {
        const response = await fetch("/api/sync-checkins", {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({ records })
        });

        if (!response.ok) {
            throw new Error("Synchronization failed");
        }

        const result = await response.json();

        for (const item of result.results) {
            if (item.status === "synced") {
                await deletePendingCheckin(item.checkin_uuid);
            }
        }

        await updatePendingCount();

    } catch (error) {
        scanMessage.textContent =
            "Synchronization pending. Will retry automatically.";
    }
}


async function updatePendingCount() {
    const records = await getPendingCheckins();

    document.getElementById("pendingCount").textContent =
        `Pending check-ins: ${records.length}`;
}


async function handleScan(token) {
    if (processing) return;

    processing = true;

    try {
        if (scanning) {
            await scanner.stop();
            scanning = false;
        }

        startButton.disabled = false;
        stopButton.disabled = true;

        if (navigator.onLine) {
            await onlineCheckin(token);
        } else {
            await offlineCheckin(token);
        }

    } catch (error) {
        scanMessage.textContent =
            "Unable to process this pass.";

        console.error(error);

    } finally {
        processing = false;
    }
}


startButton.addEventListener("click", async () => {
    if (scanning || processing) return;

    try {
        await scanner.start(
            { facingMode: "environment" },
            {
                fps: 10,
                qrbox: { width: 250, height: 250 }
            },
            handleScan,
            () => {}
        );

        scanning = true;
        startButton.disabled = true;
        stopButton.disabled = false;

        scanMessage.textContent = "Scanner active.";

    } catch (error) {
        scanMessage.textContent =
            "Camera unavailable. Check camera permission.";
    }
});


stopButton.addEventListener("click", async () => {
    if (!scanning) return;

    await scanner.stop();

    scanning = false;
    startButton.disabled = false;
    stopButton.disabled = true;
});


window.addEventListener("online", async () => {
    document.getElementById("connectionStatus").textContent = "Online";

    await syncPendingCheckins();
    await refreshPassCache();
});


window.addEventListener("offline", () => {
    document.getElementById("connectionStatus").textContent = "Offline";
});


async function initializeScanner() {
    await openDatabase();

    document.getElementById("connectionStatus").textContent =
        navigator.onLine ? "Online" : "Offline";

    if (navigator.onLine) {
        await refreshPassCache();
        await syncPendingCheckins();
    }

    await updatePendingCount();
}


initializeScanner().catch(error => {
    console.error("Offline storage initialization failed:", error);
    scanMessage.textContent = "Local storage is unavailable.";
});


setInterval(() => {
    if (navigator.onLine) {
        syncPendingCheckins();
    }
}, 5000);