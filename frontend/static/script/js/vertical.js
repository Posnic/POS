/*
--------------------------------------------------------------
  Template Name: Soyuz - Bootstrap 4x Admin Dashboard Template
  File: Core JS File
--------------------------------------------------------------
 */
"use strict";
$(document).ready(function() {
    var desktop = window.matchMedia('(min-width: 768px)');
    var body = $('body');
    var mobileMenu = $('.topbar-mobile .menu-hamburger');
    var mobileOptions = $('.topbar-mobile .topbar-toggle-hamburger');
    function syncControls() {
        var menu = body.hasClass('toggle-menu');
        var options = body.hasClass('topbar-toggle-menu');
        mobileMenu.attr('aria-expanded', String(!desktop.matches && menu));
        mobileOptions.attr('aria-expanded', String(!desktop.matches && options));
        $('.menu-hamburger img.menu-hamburger-close').toggle(menu);
        $('.menu-hamburger img.menu-hamburger-collapse').toggle(!menu);
        mobileOptions.find('i').toggleClass('icon-x', options).toggleClass('icon-more-horizontal', !options);
        mobileMenu.find('i').toggleClass('icon-x', menu).toggleClass('icon-menu', !menu);
    }
    $('.menu-hamburger').on('click', function(e) {
        e.preventDefault();
        body.removeClass('topbar-toggle-menu').toggleClass('toggle-menu');
    });
    mobileOptions.on('click', function() {
        body.removeClass('toggle-menu').toggleClass('topbar-toggle-menu');
    });
    // Some routes also open or collapse the rail outside the menu handlers.
    new MutationObserver(syncControls).observe(document.body, {attributes:true, attributeFilter:['class']});
    // The same class opens a phone drawer and collapses the desktop rail.
    // Remember the desktop choice for this route only, never the phone drawer.
    function mediaSize() {
        if (!desktop.matches) {
            body.data('desktopRail', body.hasClass('toggle-menu') ? location.hash : null);
        }
        var collapsed = desktop.matches && body.data('desktopRail') === location.hash;
        body.removeClass('topbar-toggle-menu').toggleClass('toggle-menu', collapsed);
        syncControls();
    }
    if (!desktop.matches) mediaSize();
    desktop.addEventListener('change', mediaSize);
    $('.leftbar, .topbar-mobile, .topbar').on('keydown', function (event) {
        if (desktop.matches || event.key !== 'Escape' || event.isDefaultPrevented() ||
            $(event.target).closest('.dropdown.show').length) return;
        var toggle = body.hasClass('toggle-menu') ? mobileMenu :
            body.hasClass('topbar-toggle-menu') ? mobileOptions : null;
        if (toggle) {
            event.preventDefault();
            toggle.trigger('click').trigger('focus');
        }
    });
    /* -- Bootstrap Popover -- */
    $('[data-toggle="popover"]').popover();
    // Bootstrap delegates both events, including the first focus on a child
    // of a hint and controls inserted after startup. Keep one shared handler.
    // Synchronous dismissal keeps a refocusing dropdown from leaving a
    // transparent tooltip over the next control while Bootstrap fades out.
    body.tooltip({selector: '[data-toggle="tooltip"]', container: 'body', animation: false,
        placement: 'top', trigger: 'hover focus', delay: {show: 250, hide: 0}});
    // Focus moves between the trigger and the menu inside one tooltip
    // host. Suppress both visible hints and delayed ones while it is open.
    body.on('show.bs.dropdown', '#dropdown-theme', function () {
        var host = $(this).closest('[data-toggle="tooltip"]');
        if (host.data('bs.tooltip')) host.tooltip('hide');
    });
    body.on('show.bs.tooltip', function (event) {
        if ($(event.target).children('.themebar').find('#dropdown-theme.show').length) event.preventDefault();
    });
    body.on('keydown', function (event) {
        if (event.key !== 'Escape') return;
        $('[data-toggle="tooltip"][aria-describedby]').each(function () {
            if ($(this).data('bs.tooltip')) $(this).tooltip('hide');
        });
        // Bootstrap 4.3 dispatches a click even on a closed dropdown when
        // Escape reaches its document handler. Only open menus need that click.
        var toggle = $(event.target).closest('.topbar [data-toggle="dropdown"]');
        if (toggle.length && toggle.attr('aria-expanded') !== 'true' && !toggle.parent().hasClass('show')) {
            event.preventDefault();
            event.stopPropagation();
        }
    });
});