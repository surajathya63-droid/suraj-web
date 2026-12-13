/* Mobile menu for generated pages (index.html has its own inline handler). */
document.addEventListener("DOMContentLoaded", function () {
    "use strict";
    var toggle = document.getElementById("menuToggle");
    var menu = document.getElementById("navMenu");
    if (!toggle || !menu) return;

    toggle.addEventListener("click", function () {
        var open = menu.classList.toggle("active");
        toggle.setAttribute("aria-expanded", open ? "true" : "false");
    });
    menu.querySelectorAll("a").forEach(function (link) {
        link.addEventListener("click", function () {
            menu.classList.remove("active");
            toggle.setAttribute("aria-expanded", "false");
        });
    });
});
