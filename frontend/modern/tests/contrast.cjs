module.exports=async function contrast(page,selector) {
    return page.evaluate(selector => {
        const element = document.querySelector(selector);
        const style = getComputedStyle(element);
        // Text such as inline validation uses the dialog's painted background.
        let parent = element;
        let background = style.backgroundColor;
        while (background === 'rgba(0, 0, 0, 0)' && parent.parentElement) {
            parent = parent.parentElement;
            background = getComputedStyle(parent).backgroundColor;
        }
        if (!background.startsWith('rgb(')) throw Error('Unresolved background for '+selector);
        function luminance(rgb) {
            const [r,g,b] = rgb.match(/\d+/g).map(n => n/255)
                .map(c => c <= .04045 ? c/12.92 : ((c+.055)/1.055)**2.4);
            return .2126*r + .7152*g + .0722*b;
        }
        const values = [style.color, background].map(luminance);
        return (Math.max(...values)+.05)/(Math.min(...values)+.05);
    },selector);
};
