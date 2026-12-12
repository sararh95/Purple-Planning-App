/* Purple Planning service worker — push notifications only (no caching).
   Payload: { title, body, url } sent by functions/src/reminders.ts. */

self.addEventListener('push', (event) => {
    let data = { title: 'Purple Planning', body: 'You have upcoming bills.', url: '/#/dashboard' };
    try {
        if (event.data) data = { ...data, ...event.data.json() };
    } catch (_) { /* keep defaults on malformed payload */ }

    event.waitUntil(
        self.registration.showNotification(data.title, {
            body: data.body,
            icon: '/icon.svg',
            badge: '/icon.svg',
            data: { url: data.url }
        })
    );
});

self.addEventListener('notificationclick', (event) => {
    event.notification.close();
    const url = (event.notification.data && event.notification.data.url) || '/';
    event.waitUntil(
        clients.matchAll({ type: 'window', includeUncontrolled: true }).then((wins) => {
            for (const win of wins) {
                if ('focus' in win) { win.navigate(url); return win.focus(); }
            }
            return clients.openWindow(url);
        })
    );
});
