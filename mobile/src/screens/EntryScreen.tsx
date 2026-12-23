import React, { useEffect, useRef, useState } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import {
  STUDENT_EMAIL_DOMAIN,
  authenticateAdmin,
  authenticateStudent,
  registerStudentAccount,
} from '../services/authService';
import {
  AppMode,
  AuthSession,
  StoredStudentAccount,
} from '../types/evacuation';

interface EntryScreenProps {
  registeredStudents: StoredStudentAccount[];
  initialRole?: AppMode;
  initialStudentUsername?: string;
  initialAdminUsername?: string;
  onAuthSuccess: (
    session: AuthSession,
    updatedStudents?: StoredStudentAccount[]
  ) => void;
}

type StudentAuthTab = 'login' | 'register';

export function EntryScreen({
  registeredStudents,
  initialRole,
  initialStudentUsername,
  initialAdminUsername,
  onAuthSuccess,
}: EntryScreenProps) {
  const [selectedRole, setSelectedRole] = useState<AppMode>(
    initialRole ?? 'student'
  );
  const [studentTab, setStudentTab] = useState<StudentAuthTab>('login');

  const [studentUsername, setStudentUsername] = useState<string>(
    initialStudentUsername ?? ''
  );
  const [studentPassword, setStudentPassword] = useState<string>('');

  const [adminUsername, setAdminUsername] = useState<string>(
    initialAdminUsername ?? ''
  );
  const [adminPassword, setAdminPassword] = useState<string>('');

  const [showPassword, setShowPassword] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const studentPasswordInputRef = useRef<React.ElementRef<typeof TextInput>>(null);
  const adminPasswordInputRef = useRef<React.ElementRef<typeof TextInput>>(null);

  useEffect(() => {
    setSelectedRole(initialRole ?? 'student');
  }, [initialRole]);

  useEffect(() => {
    setStudentUsername(initialStudentUsername ?? '');
  }, [initialStudentUsername]);

  useEffect(() => {
    setAdminUsername(initialAdminUsername ?? '');
  }, [initialAdminUsername]);

  const handleSelectRole = (role: AppMode) => {
    if (role === selectedRole) {
      return;
    }
    setSelectedRole(role);
    setErrorMessage(null);
    setShowPassword(false);
  };

  const handleSelectStudentTab = (tab: StudentAuthTab) => {
    if (tab === studentTab) {
      return;
    }
    setStudentTab(tab);
    setErrorMessage(null);
    setShowPassword(false);
  };

  const handleStudentSubmit = () => {
    if (studentTab === 'register') {
      const result = registerStudentAccount(
        registeredStudents,
        studentUsername,
        studentPassword
      );
      if (!result.ok) {
        setErrorMessage(result.error);
        return;
      }
      setErrorMessage(null);
      onAuthSuccess(result.session, result.accounts);
      return;
    }

    const result = authenticateStudent(
      registeredStudents,
      studentUsername,
      studentPassword
    );
    if (!result.ok) {
      setErrorMessage(result.error);
      return;
    }
    setErrorMessage(null);
    onAuthSuccess(result.session);
  };

  const handleAdminSubmit = () => {
    const result = authenticateAdmin(adminUsername, adminPassword);
    if (!result.ok) {
      setErrorMessage(result.error);
      return;
    }
    setErrorMessage(null);
    onAuthSuccess(result.session);
  };

  const isStudentRole = selectedRole === 'student';

  return (
    <KeyboardAvoidingView
      style={styles.keyboardRoot}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView
        style={styles.container}
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag">
        <View style={styles.heroBlock}>
          <View style={styles.universityPill}>
            <Text style={styles.universityPillText}>
              Izmir University of Economics
            </Text>
          </View>
          <Text style={styles.title}>M Block Evacuation</Text>
          <Text style={styles.subtitle}>
            Emergency indoor evacuation routing for M Block (Floors 0–5). Log in
            to access real-time exit routes and passage alerts.
          </Text>
        </View>

        <View style={styles.authCard}>
          {/* Role Segmented Control */}
          <View style={styles.roleSegmentedControl}>
            <TouchableOpacity
              style={[
                styles.roleSegmentBtn,
                isStudentRole && styles.roleSegmentBtnActive,
              ]}
              onPress={() => handleSelectRole('student')}
              activeOpacity={0.8}>
              <Text
                style={[
                  styles.roleSegmentText,
                  isStudentRole && styles.roleSegmentTextActive,
                ]}>
                Student
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[
                styles.roleSegmentBtn,
                !isStudentRole && styles.roleSegmentBtnActive,
              ]}
              onPress={() => handleSelectRole('admin')}
              activeOpacity={0.8}>
              <Text
                style={[
                  styles.roleSegmentText,
                  !isStudentRole && styles.roleSegmentTextActive,
                ]}>
                Admin
              </Text>
            </TouchableOpacity>
          </View>

          {isStudentRole ? (
            <View style={styles.formSection}>
              {/* Compact Log In / Register Tabs */}
              <View style={styles.subTabRow}>
                <TouchableOpacity
                  style={[
                    styles.subTabBtn,
                    studentTab === 'login' && styles.subTabBtnActive,
                  ]}
                  onPress={() => handleSelectStudentTab('login')}
                  activeOpacity={0.8}>
                  <Text
                    style={[
                      styles.subTabText,
                      studentTab === 'login' && styles.subTabTextActive,
                    ]}>
                    Log In
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[
                    styles.subTabBtn,
                    studentTab === 'register' && styles.subTabBtnActive,
                  ]}
                  onPress={() => handleSelectStudentTab('register')}
                  activeOpacity={0.8}>
                  <Text
                    style={[
                      styles.subTabText,
                      studentTab === 'register' && styles.subTabTextActive,
                    ]}>
                    Register
                  </Text>
                </TouchableOpacity>
              </View>

              {/* Student Email Field with Fixed Domain Suffix */}
              <View style={styles.fieldGroup}>
                <Text style={styles.fieldLabel}>Student Email</Text>
                <View style={styles.emailFieldBox}>
                  <TextInput
                    style={styles.emailInput}
                    value={studentUsername}
                    onChangeText={(text) => {
                      setStudentUsername(text);
                      if (errorMessage) {
                        setErrorMessage(null);
                      }
                    }}
                    placeholder="name.surname"
                    placeholderTextColor="#9CA3AF"
                    autoCapitalize="none"
                    autoCorrect={false}
                    autoComplete="off"
                    spellCheck={false}
                    keyboardType="email-address"
                    textContentType="username"
                    returnKeyType="next"
                    submitBehavior="submit"
                    onSubmitEditing={() =>
                      studentPasswordInputRef.current?.focus()
                    }
                  />
                  <View style={styles.emailDomainBadge}>
                    <Text
                      style={styles.emailDomainText}
                      maxFontSizeMultiplier={1.1}
                      numberOfLines={1}>
                      {STUDENT_EMAIL_DOMAIN}
                    </Text>
                  </View>
                </View>
              </View>

              {/* Student Password Field */}
              <View style={styles.fieldGroup}>
                <Text style={styles.fieldLabel}>Password</Text>
                <View style={styles.passwordFieldBox}>
                  <TextInput
                    ref={studentPasswordInputRef}
                    style={styles.passwordInput}
                    value={studentPassword}
                    onChangeText={(text) => {
                      setStudentPassword(text);
                      if (errorMessage) {
                        setErrorMessage(null);
                      }
                    }}
                    secureTextEntry={!showPassword}
                    placeholder={
                      studentTab === 'register'
                        ? 'Create password (min. 4 characters)'
                        : 'Enter password'
                    }
                    placeholderTextColor="#9CA3AF"
                    autoCapitalize="none"
                    autoCorrect={false}
                    autoComplete="off"
                    spellCheck={false}
                    textContentType="oneTimeCode"
                    returnKeyType="done"
                    onSubmitEditing={handleStudentSubmit}
                  />
                  <TouchableOpacity
                    style={styles.showHideBtn}
                    onPress={() => setShowPassword((prev) => !prev)}
                    activeOpacity={0.7}>
                    <Text style={styles.showHideText}>
                      {showPassword ? 'Hide' : 'Show'}
                    </Text>
                  </TouchableOpacity>
                </View>
              </View>

              {errorMessage ? (
                <View style={styles.errorBanner}>
                  <Text style={styles.errorBannerText}>{errorMessage}</Text>
                </View>
              ) : null}

              <TouchableOpacity
                style={[
                  styles.primaryActionBtn,
                  studentTab === 'register' && styles.primaryActionBtnAccent,
                ]}
                onPress={handleStudentSubmit}
                activeOpacity={0.85}>
                <Text style={styles.primaryActionText}>
                  {studentTab === 'register'
                    ? 'Register & Continue'
                    : 'Log In'}
                </Text>
              </TouchableOpacity>

              <Text style={styles.rememberNote}>
                You will stay logged in automatically until you log out.
              </Text>
            </View>
          ) : (
            <View style={styles.formSection}>
              <Text style={styles.adminFormHeading}>Admin Log In</Text>

              <View style={styles.fieldGroup}>
                <Text style={styles.fieldLabel}>Username</Text>
                <TextInput
                  style={styles.standardInput}
                  value={adminUsername}
                  onChangeText={(text) => {
                    setAdminUsername(text);
                    if (errorMessage) {
                      setErrorMessage(null);
                    }
                  }}
                  placeholder="Admin username"
                  placeholderTextColor="#9CA3AF"
                  autoCapitalize="none"
                  autoCorrect={false}
                  autoComplete="off"
                  spellCheck={false}
                  textContentType="username"
                  returnKeyType="next"
                  submitBehavior="submit"
                  onSubmitEditing={() => adminPasswordInputRef.current?.focus()}
                />
              </View>

              <View style={styles.fieldGroup}>
                <Text style={styles.fieldLabel}>Password</Text>
                <View style={styles.passwordFieldBox}>
                  <TextInput
                    ref={adminPasswordInputRef}
                    style={styles.passwordInput}
                    value={adminPassword}
                    onChangeText={(text) => {
                      setAdminPassword(text);
                      if (errorMessage) {
                        setErrorMessage(null);
                      }
                    }}
                    secureTextEntry={!showPassword}
                    placeholder="Admin password"
                    placeholderTextColor="#9CA3AF"
                    autoCapitalize="none"
                    autoCorrect={false}
                    autoComplete="off"
                    spellCheck={false}
                    textContentType="oneTimeCode"
                    returnKeyType="done"
                    onSubmitEditing={handleAdminSubmit}
                  />
                  <TouchableOpacity
                    style={styles.showHideBtn}
                    onPress={() => setShowPassword((prev) => !prev)}
                    activeOpacity={0.7}>
                    <Text style={styles.showHideText}>
                      {showPassword ? 'Hide' : 'Show'}
                    </Text>
                  </TouchableOpacity>
                </View>
              </View>

              {errorMessage ? (
                <View style={styles.errorBanner}>
                  <Text style={styles.errorBannerText}>{errorMessage}</Text>
                </View>
              ) : null}

              <TouchableOpacity
                style={styles.primaryActionBtn}
                onPress={handleAdminSubmit}
                activeOpacity={0.85}>
                <Text style={styles.primaryActionText}>Log In as Admin</Text>
              </TouchableOpacity>

              <Text style={styles.rememberNote}>
                You will stay logged in automatically until you log out.
              </Text>
            </View>
          )}
        </View>

        <View style={styles.footerNote}>
          <Text style={styles.footerNoteText}>
            M Block • Floors 0–5 • 35 Classes • 2 Exits
          </Text>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  keyboardRoot: {
    flex: 1,
    backgroundColor: '#F4F5F7',
  },
  container: {
    flex: 1,
    backgroundColor: '#F4F5F7',
  },
  content: {
    flexGrow: 1,
    paddingHorizontal: 20,
    paddingTop: 28,
    paddingBottom: 28,
    justifyContent: 'space-between',
    gap: 22,
  },
  heroBlock: {
    alignItems: 'center',
    gap: 10,
  },
  universityPill: {
    backgroundColor: '#E5E7EB',
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 999,
  },
  universityPillText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#374151',
    letterSpacing: 0.2,
  },
  title: {
    fontSize: 26,
    fontWeight: '800',
    color: '#111827',
    textAlign: 'center',
    letterSpacing: -0.4,
  },
  subtitle: {
    fontSize: 13.5,
    color: '#4B5563',
    textAlign: 'center',
    lineHeight: 20,
    maxWidth: 330,
  },
  authCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 18,
    padding: 18,
    borderWidth: 1,
    borderColor: '#E5E7EB',
    gap: 16,
    shadowColor: '#111827',
    shadowOpacity: 0.06,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
    elevation: 2,
  },
  roleSegmentedControl: {
    flexDirection: 'row',
    backgroundColor: '#F3F4F6',
    borderRadius: 12,
    padding: 4,
    gap: 4,
    borderWidth: 1,
    borderColor: '#E5E7EB',
  },
  roleSegmentBtn: {
    flex: 1,
    paddingVertical: 10,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
  },
  roleSegmentBtnActive: {
    backgroundColor: '#111827',
    shadowColor: '#000000',
    shadowOpacity: 0.08,
    shadowRadius: 3,
    shadowOffset: { width: 0, height: 1 },
    elevation: 1,
  },
  roleSegmentText: {
    fontSize: 13.5,
    fontWeight: '700',
    color: '#4B5563',
  },
  roleSegmentTextActive: {
    color: '#FFFFFF',
  },
  formSection: {
    gap: 14,
  },
  subTabRow: {
    flexDirection: 'row',
    borderBottomWidth: 1,
    borderBottomColor: '#E5E7EB',
  },
  subTabBtn: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: 9,
    borderBottomWidth: 2,
    borderBottomColor: 'transparent',
  },
  subTabBtnActive: {
    borderBottomColor: '#111827',
  },
  subTabText: {
    fontSize: 13,
    fontWeight: '600',
    color: '#6B7280',
  },
  subTabTextActive: {
    color: '#111827',
    fontWeight: '800',
  },
  adminFormHeading: {
    fontSize: 15,
    fontWeight: '800',
    color: '#111827',
  },
  fieldGroup: {
    gap: 6,
  },
  fieldLabel: {
    fontSize: 12.5,
    fontWeight: '700',
    color: '#374151',
  },
  emailFieldBox: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#D1D5DB',
    borderRadius: 10,
    backgroundColor: '#FFFFFF',
    overflow: 'hidden',
    minHeight: 44,
  },
  emailInput: {
    flex: 1,
    minWidth: 0,
    paddingHorizontal: 10,
    paddingVertical: 10,
    fontSize: 14,
    color: '#111827',
  },
  emailDomainBadge: {
    backgroundColor: '#F3F4F6',
    borderLeftWidth: 1,
    borderLeftColor: '#D1D5DB',
    paddingHorizontal: 6,
    alignSelf: 'stretch',
    justifyContent: 'center',
    flexShrink: 0,
  },
  emailDomainText: {
    fontSize: 11,
    fontWeight: '600',
    color: '#4B5563',
  },
  standardInput: {
    borderWidth: 1,
    borderColor: '#D1D5DB',
    borderRadius: 10,
    backgroundColor: '#FFFFFF',
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
    color: '#111827',
    minHeight: 44,
  },
  passwordFieldBox: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#D1D5DB',
    borderRadius: 10,
    backgroundColor: '#FFFFFF',
    overflow: 'hidden',
    minHeight: 44,
  },
  passwordInput: {
    flex: 1,
    minWidth: 0,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
    color: '#111827',
  },
  showHideBtn: {
    paddingHorizontal: 12,
    paddingVertical: 10,
    justifyContent: 'center',
    alignItems: 'center',
  },
  showHideText: {
    fontSize: 12.5,
    fontWeight: '700',
    color: '#374151',
  },
  errorBanner: {
    backgroundColor: '#FEF2F2',
    borderWidth: 1,
    borderColor: '#FECACA',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  errorBannerText: {
    fontSize: 12.5,
    fontWeight: '600',
    color: '#B91C1C',
    lineHeight: 18,
  },
  primaryActionBtn: {
    backgroundColor: '#111827',
    borderRadius: 11,
    paddingVertical: 13,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 2,
  },
  primaryActionBtnAccent: {
    backgroundColor: '#DC2626',
  },
  primaryActionText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '800',
    letterSpacing: 0.2,
  },
  rememberNote: {
    fontSize: 11.5,
    color: '#6B7280',
    textAlign: 'center',
    lineHeight: 16,
  },
  footerNote: {
    alignItems: 'center',
  },
  footerNoteText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#6B7280',
    textAlign: 'center',
  },
});
