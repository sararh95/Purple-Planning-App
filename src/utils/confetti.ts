
export const triggerConfetti = () => {
    const colors = ['#a855f7', '#ec4899', '#f97316', '#3b82f6'];
    const confettiCount = 100;

    for (let i = 0; i < confettiCount; i++) {
        const el = document.createElement('div');
        el.style.position = 'fixed';
        el.style.width = '6px';
        el.style.height = '6px';
        el.style.backgroundColor = colors[Math.floor(Math.random() * colors.length)];
        el.style.left = Math.random() * 100 + 'vw';
        el.style.top = '-10px';
        el.style.zIndex = '9999';
        el.style.pointerEvents = 'none';
        el.style.borderRadius = '50%';

        // Physics
        const speed = Math.random() * 3 + 2;
        const angle = Math.random() * 2 * Math.PI;
        const spin = Math.random() * 360;

        document.body.appendChild(el);

        const animation = el.animate([
            { transform: `translate(0, 0) rotate(0deg)`, opacity: 1 },
            { transform: `translate(${Math.cos(angle) * 50}px, 100vh) rotate(${spin}deg)`, opacity: 0 }
        ], {
            duration: Math.random() * 2000 + 1500,
            easing: 'cubic-bezier(0.25, 1, 0.5, 1)'
        });

        animation.onfinish = () => el.remove();
    }
};
