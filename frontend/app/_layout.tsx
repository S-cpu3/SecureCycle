import React, { useEffect, useMemo } from 'react';
import { StatusBar } from "react-native";
import { DatabaseProvider } from "@/contexts/DatabaseProvider";
import { ThemeProvider, useTheme } from "@/contexts/ThemeContext";
import { AuthProvider, useAuth } from "@/contexts/AuthContext";
import { Href, Stack, useRouter, useSegments } from "expo-router";
import { PaperProvider } from 'react-native-paper';
import PrivacyShield from "@/components/PrivacyShield";
import { buildPaperTheme } from "@/theme/theme";
import { gateRedirect } from "@/utils/routeGate";

// Decides which routes are reachable:
//  - duress session: the error screen or tabs backed by the isolated decoy database
//  - locked:         only the lock screen
//  - unlocked:       everything except the decoy screen
// This is what enforces the lock, so deep links (safecycle:///profile) and
// restored navigation state can't skip the PIN.
function AuthGate({ children }: { children: React.ReactNode }) {
  const { isUnlocked, isDuress, hasDecoyData } = useAuth();
  const segments = useSegments();
  const router = useRouter();

  useEffect(() => {
    const target = gateRedirect(segments[0], isUnlocked, isDuress, hasDecoyData);

    if (target) {
      // typedRoutes is on, so the plain string from gateRedirect needs a cast.
      router.replace(target as Href);
    }
  }, [isUnlocked, isDuress, hasDecoyData, segments, router]);

  return <>{children}</>;
}

function SessionStack() {
  const { isUnlocked, isDuress, hasDecoyData } = useAuth();
  const { colors } = useTheme();
  return (
    <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.background } }}>
      <Stack.Protected guard={!isUnlocked && !isDuress}>
        <Stack.Screen name="lock" />
        <Stack.Screen name="index" />
      </Stack.Protected>
      <Stack.Protected guard={isUnlocked || hasDecoyData}>
        <Stack.Screen name="(tabs)" />
      </Stack.Protected>
      <Stack.Protected guard={isDuress && !hasDecoyData}>
        <Stack.Screen name="decoy" options={{ gestureEnabled: false }} />
      </Stack.Protected>
      <Stack.Protected guard={isUnlocked && !isDuress}>
        <Stack.Screen name="db-debug" />
      </Stack.Protected>
    </Stack>
  );
}

// Themed shell: the Paper theme, status bar and screen background all follow the
// user's System / Light / Dark choice from ThemeProvider.
function ThemedApp() {
  const { colors, scheme } = useTheme();
  const paperTheme = useMemo(() => buildPaperTheme(scheme, colors), [scheme, colors]);

  return (
    <PaperProvider theme={paperTheme}>
      <StatusBar barStyle={scheme === "dark" ? "light-content" : "dark-content"} />
      <DatabaseProvider>
        <AuthProvider>
          <AuthGate>
            <PrivacyShield>
              <SessionStack />
            </PrivacyShield>
          </AuthGate>
        </AuthProvider>
      </DatabaseProvider>
    </PaperProvider>
  );
}

// Root layout: wraps the entire app in the theme provider, the SQLite database
// provider, and the auth gate. The PIN/biometric prompt itself lives in
// app/index.tsx via LockScreen.
export default function RootLayout() {
  return (
    <ThemeProvider>
      <ThemedApp />
    </ThemeProvider>
  );
}
