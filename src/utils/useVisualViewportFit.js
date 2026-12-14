import { useEffect } from 'react';

const CSS_TOP = '--vv-top';
const CSS_LEFT = '--vv-left';
const CSS_WIDTH = '--vv-width';
const CSS_HEIGHT = '--vv-height';
const CSS_KEYBOARD_INSET = '--vv-keyboard-inset';

/** Minimum inset (px) before we treat the software keyboard as open. */
const KEYBOARD_OPEN_THRESHOLD_PX = 80;

function clearViewportVars(el) {
    if (!el) return;
    el.style.removeProperty(CSS_TOP);
    el.style.removeProperty(CSS_LEFT);
    el.style.removeProperty(CSS_WIDTH);
    el.style.removeProperty(CSS_HEIGHT);
    el.style.removeProperty(CSS_KEYBOARD_INSET);
    el.classList.remove('keyboard-visible');
}

/**
 * Resize a fixed full-screen shell to window.visualViewport so inputs stay
 * visible when the mobile software keyboard is open.
 */
export function useVisualViewportFit(active, containerRef) {
    useEffect(() => {
        if (!active) {
            clearViewportVars(containerRef?.current);
            return undefined;
        }

        const el = containerRef?.current;
        const vv = window.visualViewport;
        if (!el || !vv) return undefined;

        const apply = () => {
            const keyboardInset = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
            el.style.setProperty(CSS_TOP, `${vv.offsetTop}px`);
            el.style.setProperty(CSS_LEFT, `${vv.offsetLeft}px`);
            el.style.setProperty(CSS_WIDTH, `${vv.width}px`);
            el.style.setProperty(CSS_HEIGHT, `${vv.height}px`);
            el.style.setProperty(CSS_KEYBOARD_INSET, `${keyboardInset}px`);
            el.classList.toggle('keyboard-visible', keyboardInset >= KEYBOARD_OPEN_THRESHOLD_PX);
        };

        apply();
        vv.addEventListener('resize', apply);
        vv.addEventListener('scroll', apply);
        window.addEventListener('orientationchange', apply);

        return () => {
            vv.removeEventListener('resize', apply);
            vv.removeEventListener('scroll', apply);
            window.removeEventListener('orientationchange', apply);
            clearViewportVars(el);
        };
    }, [active, containerRef]);
}