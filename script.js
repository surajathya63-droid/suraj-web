document.addEventListener("DOMContentLoaded", function () {

    // Get Started Button
    let startBtn = document.getElementById("startBtn");
    let welcomeMsg = document.getElementById("welcomeMsg");

    if (startBtn) {
        startBtn.addEventListener("click", function () {
            if (welcomeMsg) {
                welcomeMsg.innerText = "Welcome to Suraj Web!";
            }
        });
    }

    // Contact Form
    let contactForm = document.getElementById("contactForm");
    let thankYou = document.getElementById("thankYou");

    if (contactForm) {
        contactForm.addEventListener("submit", function (e) {
            e.preventDefault();

            if (thankYou) {
                thankYou.innerText = "Thank you! Your message has been received.";
            }

            contactForm.reset();
        });
    }

    // Mobile Menu
    let menuBtn = document.getElementById("menuBtn");
    let navLinks = document.getElementById("navLinks");

    if (menuBtn && navLinks) {
        menuBtn.addEventListener("click", function () {
            navLinks.classList.toggle("active");
        });
    }

    // Dark / Light Theme
    let themeBtn = document.getElementById("themeBtn");

    if (themeBtn) {
        themeBtn.addEventListener("click", function () {
            document.body.classList.toggle("light-mode");
        });
    }

});