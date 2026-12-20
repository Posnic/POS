/*
--------------------------------------------------------------
  Template Name: Soyuz - Bootstrap 4x Admin Dashboard Template
  File: Core JS File
--------------------------------------------------------------
 */
"use strict";
$(document).ready(function() {
    /* -- Menu Hamburger -- */
    $(".menu-hamburger").on("click", function(e) {
        e.preventDefault();
        $("body").toggleClass("toggle-menu");
        $(".menu-hamburger img").toggle();
    });
    /* -- Menu Topbar Hamburger -- */    
    $(".topbar-toggle-hamburger").on("click", function(e) {
        e.preventDefault();
        $("body").toggleClass("topbar-toggle-menu");
        $(".topbar-toggle-hamburger img").toggle();    
    });
    // The same class opens a phone drawer and collapses the desktop rail.
    // Remember the desktop choice for this route only, never the phone drawer.
    var desktop = window.matchMedia('(min-width: 768px)');
    var body = $('body');
    function mediaSize() {
        if (!desktop.matches) {
            body.data('desktopRail', body.hasClass('toggle-menu') ? location.hash : null);
        }
        var collapsed = desktop.matches && body.data('desktopRail') === location.hash;
        body.toggleClass('toggle-menu', collapsed);
        $('.menu-hamburger img.menu-hamburger-close').toggle(collapsed);
        $('.menu-hamburger img.menu-hamburger-collapse').toggle(!collapsed);
    }
    if (!desktop.matches) mediaSize();
    desktop.addEventListener('change', mediaSize);
    /* -- Bootstrap Popover -- */
    $('[data-toggle="popover"]').popover();
    /* -- Bootstrap Tooltip -- */
    $('[data-toggle="tooltip"]').tooltip();
});