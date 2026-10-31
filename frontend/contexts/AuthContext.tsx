import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { AppState } from "react-native";
import type { SQLiteDatabase } from "expo-sqlite";
import { DatabaseContext } from "@/contexts/DatabaseProvider";

type Session = { mode: "locked" | "real" | "error" } | { mode: "synthetic"; database: SQLiteDatabase };
type AuthContextValue = {
  isUnlocked: boolean;
  isDuress: boolean;
  hasDecoyData: boolean;
  unlock: () => void;
  lock: () => void;
  enterDuress: (database?: SQLiteDatabase | null) => void;
};

export const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const realDatabase = useContext(DatabaseContext);
  const [session, setSession] = useState<Session>({ mode: "locked" });
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (nextState) => {
      if (nextState === "background") setSession({ mode: "locked" });
    });
    return () => subscription.remove();
  }, []);

  const unlock = useCallback(() => {
    if (AppState.currentState !== "background") setSession({ mode: "real" });
  }, []);
  const lock = useCallback(() => setSession({ mode: "locked" }), []);
  const enterDuress = useCallback((database?: SQLiteDatabase | null) => {
    if (AppState.currentState !== "background") {
      setSession(database ? { mode: "synthetic", database } : { mode: "error" });
    }
  }, []);
  const value = useMemo<AuthContextValue>(() => ({
    isUnlocked: session.mode === "real",
    isDuress: session.mode === "error" || session.mode === "synthetic",
    hasDecoyData: session.mode === "synthetic",
    unlock, lock, enterDuress,
  }), [session.mode, unlock, lock, enterDuress]);

  return (
    <AuthContext.Provider value={value}>
      {/* Remount every screen when switching sessions, discarding cached real rows and modals. */}
      <DatabaseContext.Provider key={session.mode} value={session.mode === "synthetic" ? session.database : realDatabase}>
        {children}
      </DatabaseContext.Provider>
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth should be used within an AuthProvider");
  return ctx;
}
