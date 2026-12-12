import React, { createContext, useContext, useState } from 'react';
const Auth = createContext<{ user: { uid: string } | null }>({ user: null });
export const useAuth = () => useContext(Auth);
export function TestAuth({ children }: { children: React.ReactNode }) {
    const [user, setUser] = useState<{ uid: string } | null>(null);
    (window as any).switchUser = (uid: string | null) => setUser(uid ? { uid } : null);
    return <Auth.Provider value={{ user }}>{children}</Auth.Provider>;
}
