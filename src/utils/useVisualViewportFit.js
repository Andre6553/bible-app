import { useEffect } from 'react';

const MOBILE_MQ = '(max-width: 768px)';
/** Treat the keyboard as open when visible height drops this far vs the rest baseline. */
const KEYBOARD_DROP_PX = 80;

function isMobile() {
    return typeof window !== 'undefined' && window.matchMedia(MOBILE_MQ).matches;
}

function visibleBox() {
    const vv = window.visualViewport;
    if (vv) {
        return {
            top: vv.offsetTop,
            left: vv.offsetLeft,
            width: vv.width,
            height: vv.height,
        };
    }
    return {
        top: 0,
        left: 0,
        width: window.innerWidth,
        height: window.innerHeight,
    };
}

function setImportant(el, prop, value) {
    el.style.setProperty(prop, value, 'important');
}

function pinToVisible(el, box) {
    // Do not use `inset` — it fights top/left/width/height on fixed layers.
    setImportant(el, 'position', 'fixed');
    setImportant(el, 'top', `${box.top}px`);
    setImportant(el, 'left', `${box.left}px`);
    setImportant(el, 'width', `${box.width}px`);
    setImportant(el, 'height', `${box.height}px`);
    setImportant(el, 'max-height', `${box.height}px`);
    setImportant(el, 'right', 'auto');
    setImportant(el, 'bottom', 'auto');
    setImportant(el, 'padding', '0px');
}

function clearPin(el) {
    if (!el) return;
    [
        'position',
        'top',
        'left',
        'width',
        'height',
        'max-height',
        'right',
        'bottom',
        'padding',
    ].forEach((prop) => el.style.removeProperty(prop));
    el.classList.remove('vv-fit', 'keyboard-visible');
}

function lockPageScroll() {
    document.documentElement.classList.add('ai-vv-lock');
    document.body.classList.add('ai-vv-lock');
}

function unlockPageScroll() {
    document.documentElement.classList.remove('ai-vv-lock');
    document.body.classList.remove('ai-vv-lock');
}

/**
 * Pin a fixed full-screen overlay to the *visible* viewport on mobile so the
 * software keyboard cannot cover a bottom composer. Always pins (not only when
 * a keyboard-inset heuristic fires) — `interactive-widget=resizes-content`
 * makes innerHeight shrink with the keyboard, which hid the previous detect.
 */
export function useVisualViewportFit(active, containerRef) {
    useEffect(() => {
        if (!active) {
            clearPin(containerRef?.current);
            unlockPageScroll();
            return undefined;
        }

        let cancelled = false;
        let el = null;
        let restHeight = 0;
        let waitFrame = 0;
        const delayed = [];

        const apply = () => {
            if (cancelled || !el) return;
            if (!isMobile()) {
                clearPin(el);
                unlockPageScroll();
                return;
            }

            const box = visibleBox();
            const focused = el.contains(document.activeElement)
                && (document.activeElement.tagName === 'TEXTAREA'
                    || document.activeElement.tagName === 'INPUT');

            if (!focused && box.height > restHeight) {
                restHeight = box.height;
            }

            const dropped = restHeight > 0 ? restHeight - box.height : 0;
            const keyboardOpen = focused || dropped >= KEYBOARD_DROP_PX;

            pinToVisible(el, box);
            el.classList.add('vv-fit');
            el.classList.toggle('keyboard-visible', keyboardOpen);
            lockPageScroll();
        };

        const vv = window.visualViewport;
        const attach = (node) => {
            el = node;
            apply();
            vv?.addEventListener('resize', apply);
            vv?.addEventListener('scroll', apply);
            window.addEventListener('resize', apply);
            window.addEventListener('orientationchange', apply);
            el.addEventListener('focusin', apply);
            el.addEventListener('focusout', apply);
            [50, 150, 350, 700].forEach((ms) => {
                delayed.push(window.setTimeout(apply, ms));
            });
        };

        const waitForEl = () => {
            if (cancelled) return;
            const node = containerRef?.current;
            if (node) {
                attach(node);
                return;
            }
            waitFrame = window.requestAnimationFrame(waitForEl);
        };

        waitForEl();

        return () => {
            cancelled = true;
            if (waitFrame) window.cancelAnimationFrame(waitFrame);
            delayed.forEach((id) => window.clearTimeout(id));
            vv?.removeEventListener('resize', apply);
            vv?.removeEventListener('scroll', apply);
            window.removeEventListener('resize', apply);
            window.removeEventListener('orientationchange', apply);
            el?.removeEventListener('focusin', apply);
            el?.removeEventListener('focusout', apply);
            clearPin(el || containerRef?.current);
            unlockPageScroll();
        };
    }, [active, containerRef]);
}
