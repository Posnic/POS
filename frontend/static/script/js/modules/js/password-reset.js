(function () {
    const resetForm = document.getElementById('forgotpassword_form');
    const submit = resetForm.querySelector('[type=submit]');
    const keys = new URLSearchParams(location.search).getAll('forgotpassword_Id');
    const id = keys.length === 1 ? keys[0] : '';
    const showLabel = button => {
        const input = document.getElementById(button.getAttribute('aria-controls'));
        const show = input.type === 'password';
        button.dataset.t = show ? 'lang_show' : 'lang_hide';
        button.textContent = show ? PosnicPro.i18n.t('lang_show', 'Show') : PosnicPro.i18n.t('lang_hide', 'Hide');
    };
    const toggles = resetForm.querySelectorAll('button[aria-controls]');
    toggles.forEach(button => {
        button.addEventListener('click', () => {
            const input = document.getElementById(button.getAttribute('aria-controls'));
            input.type = input.type === 'password' ? 'text' : 'password';
            showLabel(button);
        });
    });
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) return;
        toggles.forEach(button => {
            document.getElementById(button.getAttribute('aria-controls')).type = 'password';
            showLabel(button);
        });
    });

    var params = {
        url: 'users/getUserKeyDetails',
        data: {
            user_key: id
        }
    };
    if (!id) {
        location.replace('error-email.html');
    } else PosnicPro.get(params, function (response) {
        if (response.type === 'success') {
            $("#forgot_key_value").val(response.data);
            submit.disabled = false;
        } else {
            location.replace("error-email.html");
        }
    });


    $("#forgotpassword_form").validate({
        focusInvalid: false,
        invalidHandler: function (event, validator) {
            const first = validator.errorList[0];
            if (first) first.element.focus();
        },
        errorClass: 'error-message',
        errorElement: 'span',
        errorPlacement: function (error, element) {
            error.attr('role', 'alert').insertAfter(element.closest('.reset-field'));
        },
        rules: {
            update_new_password: {
                required: true,
                minlength: 8,
                strong_password: true,
                maxlength: 20
            },
            retype_new_password: {
                required: true,
                minlength: 8,
                maxlength: 20,
                equalTo: "#update_new_password"
            }
        },
        messages: {
            update_new_password: {
                required: () => PosnicPro.i18n.t('lang_enter_new_password', 'Enter New Password'),
                minlength: "Password must be at least 8 characters",
                maxlength: "Password should not be more than 20 characters"
            },
            retype_new_password: {
                required: () => PosnicPro.i18n.t('lang_enter_confirm_password', 'Enter Confirm Password'),
                minlength: "Password must be at least 8 characters",
                maxlength: "Password should not be more than 20 characters",
                equalTo: () => PosnicPro.i18n.t('lang_passwords_do_not_match', 'Passwords do not match.')
            }
        }
    });
    $("#forgotpassword_form").submit(function (event) {
        event.preventDefault();
        if (!submit.disabled && $('#forgotpassword_form').valid()) {            // checks form for validity
            PosnicPro.users.changeUserPassword();
        }
    });
})();
