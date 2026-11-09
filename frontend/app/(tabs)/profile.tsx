import { useCallback, useMemo, useState } from "react";
import { Alert, Modal, Platform, Pressable, ScrollView, StyleSheet, TextInput, View } from "react-native";
import { Button, Card, Divider, SegmentedButtons, Text } from "react-native-paper";
import MaterialCommunityIcons from "@expo/vector-icons/MaterialCommunityIcons";
import * as LocalAuthentication from "expo-local-authentication";
import Constants from "expo-constants";
import DateTimePicker, { DateTimePickerEvent } from "@react-native-community/datetimepicker";
import QRCode from "react-native-qrcode-svg";
import { useFocusEffect } from "expo-router";
import { Appearance, useTheme, useThemedStyles } from "@/contexts/ThemeContext";
import { cardShadow, ColorScheme, Palette, radius, size, space, type } from "@/theme/tokens";
import { useDatabase } from "@/hooks/use-database";
import { getExportData, getHomeCycleData } from "@/dao/cycleDao";
import { ensurePrimaryUser, updateUserPin, updateUserProfile, UserProfile } from "@/dao/userDao";
import { getSecuritySettings, saveShareToken, setBiometricEnabled } from "@/dao/securityDao";

// FIX 11a: New imports for duress PIN and auto-wipe/erase components
import DuressPinCard from "@/components/DuressPinCard";
import AutoWipeCard from "@/components/AutoWipeCard";
import AutoEraseCard from "@/components/AutoEraseCard";
import { checkDuressPin, getDuressConfig } from "@/dao/duressDao";
import {
  DoctorAppointment,
  ensureWellnessFeatureTables,
  getDoctorAppointments,
  getRecentHeartRateReadings,
  getRecentWellnessCheckIns,
  HeartRateReading,
  WELLNESS_MOOD_LABELS,
  WellnessCheckIn,
} from "@/dao/wellnessDao";

// Local types for the security settings snapshot and the QR/PDF share payload.
type SecurityState = {
  biometric_enabled: number;
  failed_attempts: number;
  lockout_until: string | null;
};

type SharePayload = {
  version: number;
  token: string;
  exportedAt: string;
  patient: {
    firstName: string;
    lastName: string;
    birthDate: string;
  };
  summary: {
    phase: string;
    cycleDay: number;
    ovulationDay: number;
    periodDays: number[];
    fertileDays: number[];
  };
  recentEntries: {
    date: string;
    entry_type: string;
    intensity: string | null;
    symptom_type: string | null;
    notes: string | null;
  }[];
};

type PdfExtras = {
  cycles: { start_date: string; end_date: string | null }[];
  wellnessCheckIns: WellnessCheckIn[];
  appointments: DoctorAppointment[];
  heartRateReadings: HeartRateReading[];
};

// Utility helpers: date formatting, date-picker conversion, and share token generation.
function createShareToken() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function formatBirthDate(value: string) {
  if (!value) {
    return "Select birthday";
  }

  const parsed = new Date(`${value}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) {
    return "Select birthday";
  }

  return parsed.toLocaleDateString(undefined, {
    month: "long",
    day: "numeric",
    year: "numeric",
  });
}

function toPickerDate(value: string) {
  const parsed = value ? new Date(`${value}T00:00:00`) : new Date("1998-01-01T00:00:00");
  return Number.isNaN(parsed.getTime()) ? new Date("1998-01-01T00:00:00") : parsed;
}

function toIsoBirthDate(value: Date) {
  const year = value.getFullYear();
  const month = `${value.getMonth() + 1}`.padStart(2, "0");
  const day = `${value.getDate()}`.padStart(2, "0");
  return `${year}-${month}-${day}`;
}

// PDF HTML template: used by the doctor-export feature to produce a printable cycle summary.
function buildPdfTable(headers: string[], rows: (string | number | null | undefined)[][], emptyText: string) {
  if (rows.length === 0) {
    return `<p>${emptyText}</p>`;
  }

  const head = headers
    .map((header) => `<th style="text-align: left; border-bottom: 1px solid #ccc; padding: 8px 0;">${header}</th>`)
    .join("");
  const body = rows
    .map((row) => `<tr>${row.map((cell) => `<td>${cell ?? "-"}</td>`).join("")}</tr>`)
    .join("");

  return `
        <table style="width: 100%; border-collapse: collapse;">
          <thead>
            <tr>${head}</tr>
          </thead>
          <tbody>${body}</tbody>
        </table>`;
}

function buildPdfHtml(payload: SharePayload, extras: PdfExtras) {
  const patientName = `${payload.patient.firstName} ${payload.patient.lastName}`.trim() || "SecureCycle User";
  const rows = payload.recentEntries
    .map(
      (entry) =>
        `<tr><td>${entry.date}</td><td>${entry.entry_type}</td><td>${entry.intensity ?? "-"}</td><td>${entry.symptom_type ?? "-"}</td><td>${entry.notes ?? "-"}</td></tr>`
    )
    .join("");

  const cycleTable = buildPdfTable(
    ["Start date", "End date"],
    extras.cycles.map((cycle) => [cycle.start_date, cycle.end_date ?? "Ongoing"]),
    "No cycles logged."
  );
  const wellnessTable = buildPdfTable(
    ["Date", "Mood", "Energy", "Sleep (hrs)", "Water (glasses)", "Symptoms"],
    extras.wellnessCheckIns.map((checkIn) => [
      checkIn.date,
      WELLNESS_MOOD_LABELS[checkIn.mood] ?? checkIn.mood,
      `${checkIn.energy}/5`,
      checkIn.sleep_hours,
      checkIn.water_glasses,
      checkIn.symptoms,
    ]),
    "No wellness check-ins logged."
  );
  const appointmentTable = buildPdfTable(
    ["Date", "Time", "Clinician", "Location", "Notes"],
    extras.appointments.map((appointment) => [
      appointment.appointment_date,
      appointment.appointment_time,
      appointment.clinician,
      appointment.location,
      appointment.notes,
    ]),
    "No upcoming appointments."
  );
  const heartRateTable = buildPdfTable(
    ["Recorded", "BPM", "Note"],
    extras.heartRateReadings.map((reading) => [
      new Date(reading.recorded_at).toLocaleString(),
      reading.bpm,
      reading.note,
    ]),
    "No heart rate readings logged."
  );

  return `
    <html>
      <body style="font-family: Helvetica, Arial, sans-serif; padding: 28px; color: #260C1A;">
        <h1 style="margin-bottom: 4px;">SecureCycle Private Export</h1>
        <p style="margin-top: 0; color: #AD263A;">Generated ${payload.exportedAt}</p>
        <h2>Patient</h2>
        <p><strong>Name:</strong> ${patientName}</p>
        <p><strong>Birthday:</strong> ${payload.patient.birthDate || "Not set"}</p>
        <h2>Cycle Summary</h2>
        <p><strong>Current phase:</strong> ${payload.summary.phase}</p>
        <p><strong>Current cycle day:</strong> ${payload.summary.cycleDay}</p>
        <p><strong>Predicted ovulation day:</strong> ${payload.summary.ovulationDay}</p>
        <p><strong>Period days:</strong> ${payload.summary.periodDays.join(", ")}</p>
        <p><strong>Fertile days:</strong> ${payload.summary.fertileDays.join(", ")}</p>
        <h2>Recent Entries</h2>
        <table style="width: 100%; border-collapse: collapse;">
          <thead>
            <tr>
              <th style="text-align: left; border-bottom: 1px solid #ccc; padding: 8px 0;">Date</th>
              <th style="text-align: left; border-bottom: 1px solid #ccc; padding: 8px 0;">Type</th>
              <th style="text-align: left; border-bottom: 1px solid #ccc; padding: 8px 0;">Intensity</th>
              <th style="text-align: left; border-bottom: 1px solid #ccc; padding: 8px 0;">Symptom</th>
              <th style="text-align: left; border-bottom: 1px solid #ccc; padding: 8px 0;">Notes</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
        <h2>Cycle History</h2>${cycleTable}
        <h2>Wellness Check-ins</h2>${wellnessTable}
        <h2>Upcoming Appointments</h2>${appointmentTable}
        <h2>Heart Rate Readings</h2>${heartRateTable}
        <p style="margin-top: 24px; font-size: 12px; color: #666;">Share token: ${payload.token}</p>
      </body>
    </html>
  `;
}

import { useAuth } from "@/contexts/AuthContext";

export default function Profile() {
  const { isDuress } = useAuth();
  const db = useDatabase();
  const { colors, scheme, appearance, setAppearance } = useTheme();
  const styles = useThemedStyles(makeStyles);

  // State: user profile, security settings, cycle snapshot, edit fields, and modal visibility flags.
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [security, setSecurity] = useState<SecurityState | null>(null);
  const [phaseLabel, setPhaseLabel] = useState("");
  const [cycleDay, setCycleDay] = useState(0);
  const [daysUntilPeriod, setDaysUntilPeriod] = useState(0);
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [birthDate, setBirthDate] = useState("");
  const [birthDateDraft, setBirthDateDraft] = useState(new Date("1998-01-01T00:00:00"));
  const [showBirthDatePicker, setShowBirthDatePicker] = useState(false);
  const [newPin, setNewPin] = useState("");
  const [confirmPin, setConfirmPin] = useState("");
  const [sharePayload, setSharePayload] = useState<SharePayload | null>(null);
  const [showQrModal, setShowQrModal] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [isFaceIdBusy, setIsFaceIdBusy] = useState(false);
    const isExpoGo = Constants.executionEnvironment === "storeClient";

  // Data loading: pulls profile, security state, and cycle summary on every tab focus.
  useFocusEffect(
    useCallback(() => {
      async function load() {
        const user = await ensurePrimaryUser(db);
        const securityState = await getSecuritySettings(db, user.user_id);
        const cycle = await getHomeCycleData(db, user.user_id);

        setProfile(user);
        setSecurity(securityState);
        setFirstName(user.first_name ?? "");
        setLastName(user.last_name ?? "");
        setBirthDate(user.birth_date ?? "");
        setBirthDateDraft(toPickerDate(user.birth_date ?? ""));
        setPhaseLabel(cycle?.phaseLabel ?? "No cycle logged");
        setCycleDay(cycle?.currentCycleDay ?? 0);
        setDaysUntilPeriod(cycle ? Math.max(0, cycle.cycleLength - cycle.currentCycleDay) : 0);
      }

      load().catch((error) => {
        console.error("Failed to load profile data", error);
      });
    }, [db])
  );

  const fullName = useMemo(() => {
    const name = `${firstName} ${lastName}`.trim();
    return name || "Your profile";
  }, [firstName, lastName]);

  const reloadSecurity = async (userId: number) => {
    const securityState = await getSecuritySettings(db, userId);
    setSecurity(securityState);
  };

  // Profile save: writes updated name and birth date to the database.
  const handleSaveProfile = async () => {
    if (!profile) {
      return;
    }

    setIsSaving(true);
    try {
      const updatedProfile = await updateUserProfile(db, profile.user_id, {
        firstName,
        lastName,
        birthDate,
      });

      if (updatedProfile) {
        setProfile(updatedProfile);
      }

      Alert.alert("Saved", "Profile updated.");
    } finally {
      setIsSaving(false);
    }
  };

  const openBirthDatePicker = () => {
    setBirthDateDraft(toPickerDate(birthDate));
    setShowBirthDatePicker(true);
  };

  const handleBirthDateChange = (event: DateTimePickerEvent, selectedDate?: Date) => {
    if (Platform.OS === "android") {
      setShowBirthDatePicker(false);
    }

    if (event.type === "dismissed" || !selectedDate) {
      return;
    }

    setBirthDateDraft(selectedDate);

    if (Platform.OS === "android") {
      setBirthDate(toIsoBirthDate(selectedDate));
    }
  };

  const confirmBirthDate = () => {
    setBirthDate(toIsoBirthDate(birthDateDraft));
    setShowBirthDatePicker(false);
  };

  // PIN change: validates length and match before hashing and persisting the new PIN.
  const handleChangePin = async () => {
    if (isDuress || !profile) {
      return;
    }

    if (newPin.length !== 6 || confirmPin.length !== 6) {
      Alert.alert("PIN Required", "Enter a 6-digit PIN in both fields.");
      return;
    }

    if (newPin !== confirmPin) {
      Alert.alert("PIN Mismatch", "The two PIN entries do not match.");
      return;
    }

    // FIX 11c: Prevent setting the real PIN equal to the duress PIN
    if (await checkDuressPin(db, profile.user_id, newPin)) {
      Alert.alert("Choose a different PIN", "That PIN can't be used.");
      return;
    }

    await updateUserPin(db, profile.user_id, newPin);
    setNewPin("");
    setConfirmPin("");
    Alert.alert("PIN Updated", "The app PIN has been updated.");
  };

  // Biometric handlers: prompt Face ID/fingerprint to enable, or disable without re-authentication.
  const handleEnableBiometrics = async () => {
    if (isDuress || !profile) {
      return;
    }

    // FIX 11d: Block biometrics while duress PIN is configured
    if ((await getDuressConfig(db, profile.user_id)).isSet) {
      Alert.alert("Unavailable", "");
      return;
    }

    if (isExpoGo) {
      Alert.alert("Development Build Required", "");
      return;
    }

    setIsFaceIdBusy(true);
    try {
      const hasHardware = await LocalAuthentication.hasHardwareAsync();
      const isEnrolled = hasHardware ? await LocalAuthentication.isEnrolledAsync() : false;

      if (!hasHardware || !isEnrolled) {
        Alert.alert("Unavailable", "");
        return;
      }

      const result = await LocalAuthentication.authenticateAsync({
        promptMessage: "",
        disableDeviceFallback: true,
      });

      if (!result.success) {
        Alert.alert("Not Enabled", result.error || "");
        return;
      }

      await setBiometricEnabled(db, profile.user_id, true);
      await reloadSecurity(profile.user_id);
      Alert.alert("Enabled", "");
    } finally {
      setIsFaceIdBusy(false);
    }
  };

  const handleDisableBiometrics = async () => {
    if (isDuress || !profile) {
      return;
    }

    await setBiometricEnabled(db, profile.user_id, false);
    await reloadSecurity(profile.user_id);
    Alert.alert("Disabled", "Biometric unlock has been turned off.");
  };

  // Share payload builder: combines export data and cycle summary into a single signed object.
  const buildSharePayload = async () => {
    if (!profile) {
      return null;
    }

    const exportData = await getExportData(db, profile.user_id);
    const cycle = await getHomeCycleData(db, profile.user_id);
    const token = createShareToken();

    await saveShareToken(db, profile.user_id, token);

    if (!cycle) {
      return {
        version: 1,
        token,
        exportedAt: exportData.exportedAt,
        patient: exportData.patient,
        summary: {
          phase: "No cycle logged",
          cycleDay: 0,
          ovulationDay: 0,
          periodDays: [],
          fertileDays: [],
        },
        recentEntries: exportData.entries.slice(0, 8),
      } satisfies SharePayload;
    }

    return {
      version: 1,
      token,
      exportedAt: exportData.exportedAt,
      patient: exportData.patient,
      summary: {
        phase: cycle.phaseLabel,
        cycleDay: cycle.currentCycleDay,
        ovulationDay: cycle.ovulationDay,
        periodDays: cycle.periodDays,
        fertileDays: cycle.fertileDays,
      },
      recentEntries: exportData.entries.slice(0, 8),
    } satisfies SharePayload;
  };

  const buildPdfExtras = async (userId: number): Promise<PdfExtras> => {
    await ensureWellnessFeatureTables(db);
    const [exportData, wellnessCheckIns, appointments, heartRateReadings] = await Promise.all([
      getExportData(db, userId),
      getRecentWellnessCheckIns(db, userId, 30),
      getDoctorAppointments(db, userId, 50),
      getRecentHeartRateReadings(db, userId, 30),
    ]);

    return {
      cycles: exportData.cycles,
      wellnessCheckIns,
      appointments,
      heartRateReadings,
    };
  };

  // PDF export: renders the share payload as HTML and opens the system share sheet.
  const handleExportPdf = async () => {
    setIsExporting(true);
    try {
      const payload = await buildSharePayload();

      if (!payload) {
        return;
      }

      setSharePayload(payload);
      const extras = await buildPdfExtras(profile!.user_id);
      const Print = await import("expo-print");
      const Sharing = await import("expo-sharing");
      const file = await Print.printToFileAsync({
        html: buildPdfHtml(payload, extras),
      });
      const canShare = await Sharing.isAvailableAsync();

      if (canShare) {
        await Sharing.shareAsync(file.uri, {
          mimeType: "application/pdf",
          dialogTitle: "Share SecureCycle PDF",
        });
      } else {
        Alert.alert("PDF Ready", `PDF saved to ${file.uri}`);
      }
    } catch (error) {
      console.error("Failed to export PDF", error);
      Alert.alert("Export Failed", "PDF export is unavailable until the required Expo packages are installed.");
    } finally {
      setIsExporting(false);
    }
  };

  // QR handler: builds the share payload and opens the QR modal for doctor sharing.
  const handleShowQr = async () => {
    try {
      const payload = await buildSharePayload();

      if (!payload) {
        return;
      }

      setSharePayload(payload);
      setShowQrModal(true);
    } catch (error) {
      console.error("Failed to create QR payload", error);
      Alert.alert("QR Failed", "Unable to build the doctor share payload.");
    }
  };

  return (
    <>
      <ScrollView style={styles.container} contentContainerStyle={styles.contentContainer} showsVerticalScrollIndicator={false}>
        {/* Hero section: avatar initials, full name, privacy badges, and biometric status */}
        <View style={styles.hero}>
          <View style={styles.avatar}>
            <Text style={styles.avatarText}>
              {`${(firstName[0] || "S").toUpperCase()}${(lastName[0] || "C").toUpperCase()}`}
            </Text>
          </View>
          <Text style={styles.name}>{fullName}</Text>
          <Text style={styles.handle}>Private cycle tracking</Text>

          <View style={styles.badgeRow}>
            <View style={styles.badge}>
              <MaterialCommunityIcons name="shield-check" size={16} color={colors.ink} />
              <Text style={styles.badgeText}>Private</Text>
            </View>
            <View style={styles.badge}>
              <MaterialCommunityIcons name="face-recognition" size={16} color={colors.ink} />
              <Text style={styles.badgeText}>{security?.biometric_enabled ? "" : "PIN only"}</Text>
            </View>
          </View>
        </View>

        {/* Stat cards: cycle length, current cycle day, and days until next period */}
        <View style={styles.statRow}>
          <Card style={styles.statCard}>
            <Card.Content style={styles.statCardContent}>
              <MaterialCommunityIcons name="calendar-month" size={size.iconSm} color={colors.accent} />
              <Text style={styles.statValue}>28 days</Text>
              <Text style={styles.statLabel}>Cycle length</Text>
            </Card.Content>
          </Card>
          <Card style={styles.statCard}>
            <Card.Content style={styles.statCardContent}>
              <MaterialCommunityIcons name="heart-pulse" size={size.iconSm} color={colors.accent} />
              <Text style={styles.statValue}>Day {cycleDay}</Text>
              <Text style={styles.statLabel}>Cycle day</Text>
            </Card.Content>
          </Card>
          <Card style={styles.statCard}>
            <Card.Content style={styles.statCardContent}>
              <MaterialCommunityIcons name="clock-outline" size={size.iconSm} color={colors.accent} />
              <Text style={styles.statValue}>{daysUntilPeriod} days</Text>
              <Text style={styles.statLabel}>Until next period</Text>
            </Card.Content>
          </Card>
        </View>

        {/* Profile details card: first name, last name, and birthday inputs */}
        <Card style={styles.sectionCard}>
          <Card.Content>
            <View style={styles.sectionHeader}>
              <Text style={styles.sectionTitle}>Profile details</Text>
              <Text style={styles.sectionSubtitle}>Basic details</Text>
            </View>
            <Divider style={styles.divider} />
            <TextInput value={firstName} onChangeText={setFirstName} placeholder="First name" placeholderTextColor={colors.inkSubtle} style={styles.input} />
            <TextInput value={lastName} onChangeText={setLastName} placeholder="Last name" placeholderTextColor={colors.inkSubtle} style={styles.input} />
            <Pressable style={styles.dateButton} onPress={openBirthDatePicker}>
              <Text style={styles.dateButtonLabel}>Birthday</Text>
              <Text style={styles.dateButtonValue}>{formatBirthDate(birthDate)}</Text>
            </Pressable>
            <Button mode="contained" style={styles.primaryButton} onPress={handleSaveProfile} loading={isSaving}>
              Save profile
            </Button>
          </Card.Content>
        </Card>

        {/* Display card: System / Light / Dark appearance, stored on this device */}
        <Card style={styles.sectionCard}>
          <Card.Content>
            <View style={styles.sectionHeader}>
              <Text style={styles.sectionTitle}>Appearance</Text>
              <Text style={styles.sectionSubtitle}>Applies on this device only</Text>
            </View>
            <SegmentedButtons
              value={appearance}
              onValueChange={(value) => setAppearance(value as Appearance)}
              buttons={[
                { value: "system", label: "System", accessibilityLabel: "Match system appearance" },
                { value: "light", label: "Light", accessibilityLabel: "Light appearance" },
                { value: "dark", label: "Dark", accessibilityLabel: "Dark appearance" },
              ]}
            />
          </Card.Content>
        </Card>

        {/* Security card: PIN change fields and Face ID enable/disable controls */}
        {!isDuress && <Card style={styles.sectionCard}>
          <Card.Content>
            <View style={styles.sectionHeader}>
              <Text style={styles.sectionTitle}>Security</Text>
              <Text style={styles.sectionSubtitle}>App access</Text>
            </View>
            <Divider style={styles.divider} />
            <Text style={styles.snapshotValue}>{phaseLabel}</Text>
            <TextInput value={newPin} onChangeText={setNewPin} placeholder="New 6-digit PIN" placeholderTextColor={colors.inkSubtle} keyboardType="number-pad" maxLength={6} style={styles.input} />
            <TextInput value={confirmPin} onChangeText={setConfirmPin} placeholder="Confirm new PIN" placeholderTextColor={colors.inkSubtle} keyboardType="number-pad" maxLength={6} style={styles.input} />
            <Button mode="contained" style={styles.primaryButton} onPress={handleChangePin}>
              Update PIN
            </Button>
            <View style={styles.inlineButtons}>
              <Button mode="contained" style={[styles.primaryButton, styles.inlineButton]} onPress={handleEnableBiometrics} loading={isFaceIdBusy}>
                Enable Face ID
              </Button>
              <Button mode="outlined" textColor={colors.ink} style={[styles.secondaryButton, styles.inlineButton]} onPress={handleDisableBiometrics}>
                Disable
              </Button>
            </View>
            <Text style={styles.statusText}>
              Biometric status: {security?.biometric_enabled ? "enabled" : "disabled"}
            </Text>
          </Card.Content>
        </Card>}

        {/* FIX 11b: Show the new security configuration cards */}
        {!isDuress && <DuressPinCard style={styles.sectionCard} />}
        {!isDuress && <AutoEraseCard style={styles.sectionCard} />}
        {!isDuress && <AutoWipeCard style={styles.sectionCard} />}

        {/* Doctor export card: PDF and QR share actions */}
        <Card style={styles.sectionCard}>
          <Card.Content>
            <View style={styles.sectionHeader}>
              <Text style={styles.sectionTitle}>Doctor export</Text>
              <Text style={styles.sectionSubtitle}>Share a summary when needed</Text>
            </View>
            <Divider style={styles.divider} />
            <View style={styles.row}>
              <View style={styles.rowIcon}>
                <MaterialCommunityIcons name="file-pdf-box" size={18} color={colors.accentInk} />
              </View>
              <View style={styles.rowText}>
                <Text style={styles.rowTitle}>PDF export</Text>
                <Text style={styles.rowDescription}>Create a printable cycle summary.</Text>
              </View>
            </View>
            <View style={styles.row}>
              <View style={styles.rowIcon}>
                <MaterialCommunityIcons name="qrcode" size={18} color={colors.accentInk} />
              </View>
              <View style={styles.rowText}>
                <Text style={styles.rowTitle}>Doctor QR</Text>
                <Text style={styles.rowDescription}>Show a quick share code for viewing on another device.</Text>
              </View>
            </View>
            <View style={styles.inlineButtons}>
              <Button mode="contained" style={[styles.primaryButton, styles.inlineButton]} onPress={handleExportPdf} loading={isExporting}>
                Export PDF
              </Button>
              <Button mode="outlined" textColor={colors.ink} style={[styles.secondaryButton, styles.inlineButton]} onPress={handleShowQr}>
                Show QR
              </Button>
            </View>
          </Card.Content>
        </Card>
      </ScrollView>

      {/* QR share modal */}
      <Modal visible={showQrModal} transparent animationType="fade" onRequestClose={() => setShowQrModal(false)}>
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>Doctor share QR</Text>
            <Text style={styles.modalText}>Scan this code to read the shared summary.</Text>
            {sharePayload ? (
              <>
                <View style={styles.qrWrap}>
                  <QRCode value={JSON.stringify(sharePayload)} size={220} />
                </View>
                <Text style={styles.modalToken}>Share token: {sharePayload.token}</Text>
              </>
            ) : null}
            <Pressable style={styles.modalClose} onPress={() => setShowQrModal(false)}>
              <Text style={styles.modalCloseText}>Close</Text>
            </Pressable>
          </View>
        </View>
      </Modal>

      {/* iOS birth date picker modal; Android uses the inline native picker below */}
      <Modal visible={showBirthDatePicker && Platform.OS === "ios"} transparent animationType="fade" onRequestClose={() => setShowBirthDatePicker(false)}>
        <View style={styles.modalBackdrop}>
          <View style={styles.dateModalCard}>
            <Text style={styles.modalTitle}>Birthday</Text>
            <DateTimePicker
              value={birthDateDraft}
              mode="date"
              display="spinner"
              maximumDate={new Date()}
              onChange={handleBirthDateChange}
              textColor={colors.ink}
              themeVariant={scheme}
            />
            <View style={styles.inlineButtons}>
              <Button mode="outlined" textColor={colors.ink} style={[styles.dateModalButton, styles.dateModalSecondary]} onPress={() => setShowBirthDatePicker(false)}>
                Cancel
              </Button>
              <Button mode="contained" style={styles.dateModalButton} onPress={confirmBirthDate}>
                Done
              </Button>
            </View>
          </View>
        </View>
      </Modal>

      {showBirthDatePicker && Platform.OS === "android" ? (
        <DateTimePicker
          value={birthDateDraft}
          mode="date"
          display="default"
          themeVariant={scheme}
          maximumDate={new Date()}
          onChange={handleBirthDateChange}
        />
      ) : null}
    </>
  );
}

const makeStyles = (colors: Palette, scheme: ColorScheme) => StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.background,
  },
  contentContainer: {
    paddingHorizontal: space[4],
    paddingTop: space[6],
    paddingBottom: space[8] * 2,
  },
  hero: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    padding: space[6],
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: "center",
    marginBottom: space[6],
    ...cardShadow(scheme),
  },
  avatar: {
    width: 88,
    height: 88,
    borderRadius: radius.full,
    backgroundColor: colors.primary,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: space[4],
  },
  avatarText: {
    color: colors.onPrimary,
    fontSize: 26,
    fontWeight: "700",
  },
  name: {
    ...type.screenTitle,
    fontSize: 26,
    lineHeight: 32,
    color: colors.ink,
    marginBottom: space[2],
    textAlign: "center",
  },
  handle: {
    ...type.body,
    fontSize: 14,
    lineHeight: 20,
    color: colors.inkMuted,
    textAlign: "center",
    marginBottom: space[4],
  },
  badgeRow: {
    flexDirection: "row",
    justifyContent: "center",
    gap: space[2],
  },
  badge: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: colors.surfaceRaised,
    borderRadius: radius.full,
    paddingHorizontal: space[3],
    paddingVertical: space[2],
    borderWidth: 1,
    borderColor: colors.border,
  },
  badgeText: {
    ...type.caption,
    fontWeight: "600",
    color: colors.ink,
    marginLeft: 6,
  },
  statRow: {
    flexDirection: "row",
    gap: space[3],
    marginBottom: space[6],
  },
  statCard: {
    flex: 1,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    ...cardShadow(scheme),
  },
  statCardContent: {
    minHeight: 118,
  },
  statValue: {
    ...type.bodyStrong,
    fontSize: 18,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
    color: colors.ink,
    marginTop: space[3],
    marginBottom: space[1],
  },
  statLabel: {
    ...type.caption,
    color: colors.inkMuted,
  },
  sectionCard: {
    marginBottom: space[4],
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    ...cardShadow(scheme),
  },
  sectionHeader: {
    marginBottom: space[3],
  },
  sectionTitle: {
    ...type.cardTitle,
    color: colors.ink,
    marginBottom: space[1],
  },
  sectionSubtitle: {
    ...type.caption,
    color: colors.inkMuted,
  },
  divider: {
    marginBottom: space[4],
    backgroundColor: colors.border,
  },
  input: {
    minHeight: size.touchTarget,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radius.sm,
    paddingHorizontal: space[4],
    paddingVertical: space[3],
    fontSize: 16,
    color: colors.ink,
    marginBottom: space[2],
    backgroundColor: colors.surface,
  },
  dateButton: {
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radius.sm,
    paddingHorizontal: space[4],
    paddingVertical: space[3],
    marginBottom: space[2],
    backgroundColor: colors.surface,
  },
  dateButtonLabel: {
    ...type.caption,
    color: colors.inkMuted,
    marginBottom: space[1],
  },
  dateButtonValue: {
    fontSize: 16,
    lineHeight: 22,
    color: colors.ink,
  },
  primaryButton: {
    borderRadius: radius.lg,
    marginTop: space[2],
  },
  secondaryButton: {
    borderRadius: radius.lg,
    borderColor: colors.borderStrong,
    marginTop: space[2],
  },
  inlineButtons: {
    flexDirection: "row",
    gap: space[3],
  },
  inlineButton: {
    flex: 1,
  },
  supportText: {
    ...type.caption,
    fontSize: 13,
    lineHeight: 18,
    color: colors.inkMuted,
    marginBottom: space[4],
  },
  statusText: {
    ...type.caption,
    fontSize: 13,
    color: colors.inkMuted,
    marginTop: space[2],
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: space[3],
  },
  rowIcon: {
    width: 34,
    height: 34,
    borderRadius: radius.full,
    backgroundColor: colors.accentSoft,
    alignItems: "center",
    justifyContent: "center",
    marginRight: space[3],
  },
  rowText: {
    flex: 1,
  },
  rowTitle: {
    ...type.bodyStrong,
    fontSize: 15,
    color: colors.ink,
    marginBottom: 2,
  },
  rowDescription: {
    ...type.caption,
    color: colors.inkMuted,
  },
  snapshotValue: {
    ...type.bodyStrong,
    fontWeight: "700",
    color: colors.ink,
    marginBottom: space[2],
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: colors.scrim,
    justifyContent: "center",
    alignItems: "center",
    padding: space[6],
  },
  modalCard: {
    width: "100%",
    maxWidth: 360,
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    padding: space[6],
    alignItems: "center",
  },
  dateModalCard: {
    width: "100%",
    maxWidth: 360,
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    padding: space[6],
  },
  modalTitle: {
    ...type.sectionTitle,
    fontSize: 22,
    lineHeight: 28,
    color: colors.ink,
    marginBottom: space[2],
  },
  modalText: {
    ...type.caption,
    fontSize: 13,
    lineHeight: 18,
    color: colors.inkMuted,
    textAlign: "center",
    marginBottom: space[4],
  },
  // QR codes stay black on white in both themes so every scanner can read them.
  qrWrap: {
    backgroundColor: "#ffffff",
    padding: 14,
    borderRadius: radius.md,
  },
  modalToken: {
    ...type.caption,
    color: colors.inkMuted,
    marginTop: space[4],
    textAlign: "center",
  },
  modalClose: {
    marginTop: space[6],
    backgroundColor: colors.primary,
    borderRadius: radius.full,
    minHeight: size.touchTarget,
    justifyContent: "center",
    paddingHorizontal: space[6],
  },
  modalCloseText: {
    ...type.bodyStrong,
    color: colors.onPrimary,
  },
  dateModalButton: {
    flex: 1,
    borderRadius: radius.lg,
  },
  dateModalSecondary: {
    borderColor: colors.borderStrong,
  },
});
