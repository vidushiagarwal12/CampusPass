
const form = document.getElementById("registrationForm");
const workshopSelect = document.getElementById("workshop_id");
const message = document.getElementById("message");
const passResult = document.getElementById("passResult");
const generateButton = document.getElementById("generateButton");
const qrImage = document.getElementById("qrImage");
const downloadButton = document.getElementById("downloadQR");

let currentQR = null;

async function loadWorkshops() {
    try {
        const response = await fetch("/api/workshops");

        if (!response.ok) {
            throw new Error("Could not load workshops.");
        }

        const workshops = await response.json();

        workshopSelect.innerHTML =
            '<option value="">Select Workshop</option>';

        workshops.forEach(workshop => {
            const seatsLeft = workshop.capacity - workshop.registered;

            const option = document.createElement("option");
            option.value = workshop.id;
            option.textContent =
                `${workshop.name} (${seatsLeft} seats left)`;

            if (seatsLeft <= 0) {
                option.disabled = true;
                option.textContent = `${workshop.name} (Full)`;
            }

            workshopSelect.appendChild(option);
        });

    } catch (error) {
        message.textContent = error.message;
    }
}

form.addEventListener("submit", async event => {
    event.preventDefault();

    generateButton.disabled = true;
    message.textContent = "Generating your pass...";
    passResult.hidden = true;

    currentQR = null;
    qrImage.removeAttribute("src");

    const studentData = {
        name: document.getElementById("name").value.trim(),
        student_id: document.getElementById("student_id").value.trim(),
        email: document.getElementById("email").value.trim(),
        workshop_id: Number(workshopSelect.value)
    };

    try {
        const response = await fetch("/api/register", {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify(studentData)
        });

        const result = await response.json();

        if (!response.ok) {
            throw new Error(result.error || "Registration failed.");
        }

        currentQR = result.qr_url;

        document.getElementById("passName").textContent =
            `Name: ${result.student_name}`;

        document.getElementById("passStudentId").textContent =
            `Student ID: ${result.student_id}`;

        document.getElementById("passWorkshop").textContent =
            `Workshop: ${result.workshop}`;

        const tokenElement = document.getElementById("passToken");

        if (tokenElement) {
            tokenElement.textContent = `Pass Token: ${result.token}`;
        }

        // Display the QR code after the image loads.
        qrImage.onload = () => {
            passResult.hidden = false;
            message.textContent = "Your CampusPass has been generated successfully.";
        };

        qrImage.onerror = () => {
            currentQR = null;
            message.textContent =
                "Pass generated, but the QR image could not be loaded.";
        };

        qrImage.src = currentQR;

        form.reset();

        await loadWorkshops();

    } catch (error) {
        message.textContent = error.message;

    } finally {
        generateButton.disabled = false;
    }
});

downloadButton.addEventListener("click", async () => {
    if (!currentQR) {
        message.textContent = "No QR code available to download.";
        return;
    }

    try {
        const response = await fetch(currentQR);

        if (!response.ok) {
            throw new Error("Could not download QR code.");
        }

        const blob = await response.blob();
        const url = URL.createObjectURL(blob);

        const link = document.createElement("a");
        link.href = url;
        link.download = "CampusPass-QR.png";

        document.body.appendChild(link);
        link.click();
        link.remove();

        setTimeout(() => URL.revokeObjectURL(url), 1000);

    } catch (error) {
        message.textContent = error.message;
    }
});

loadWorkshops();
