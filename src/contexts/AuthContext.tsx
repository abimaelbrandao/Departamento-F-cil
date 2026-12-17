import React, { createContext, useContext, useEffect, useState, useCallback } from 'react';
import { User, onAuthStateChanged, signOut } from 'firebase/auth';
import { doc, getDoc, setDoc, updateDoc, serverTimestamp } from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType } from '../firebase';

export type AuthProviderKind = 'google.com' | 'password' | 'phone';

export interface UserProfileRecord {
  uid: string;
  displayName: string;
  email?: string;
  phoneNumber?: string;
  photoURL?: string;
  authProvider: AuthProviderKind;
  role: 'operador';
}

interface AuthContextValue {
  user: User | null;
  userProfile: UserProfileRecord | null;
  authReady: boolean;
  syncingProfile: boolean;
  logout: () => Promise<void>;
  syncUserProfile: (firebaseUser: User, overrideDisplayName?: string) => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

const MAX_DISPLAY_NAME = 120;
const MAX_EMAIL = 254;
const MAX_PHONE = 30;
const MAX_PHOTO_URL = 500;

function resolveAuthProvider(firebaseUser: User): AuthProviderKind {
  const providerIds = firebaseUser.providerData.map((p) => p.providerId);
  if (providerIds.includes('google.com') && firebaseUser.emailVerified) {
    return 'google.com';
  }
  if (providerIds.includes('phone') && firebaseUser.phoneNumber) {
    return 'phone';
  }
  if (firebaseUser.email) {
    return 'password';
  }
  if (firebaseUser.phoneNumber) {
    return 'phone';
  }
  return 'password';
}

function buildSanitizedName(firebaseUser: User, overrideDisplayName?: string): string {
  const candidate =
    overrideDisplayName?.trim() ||
    firebaseUser.displayName?.trim() ||
    (firebaseUser.email ? firebaseUser.email.split('@')[0] : '') ||
    firebaseUser.phoneNumber ||
    'Operador DP';
  return candidate.slice(0, MAX_DISPLAY_NAME) || 'Operador DP';
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [userProfile, setUserProfile] = useState<UserProfileRecord | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [syncingProfile, setSyncingProfile] = useState(false);

  const syncUserProfile = useCallback(async (firebaseUser: User, overrideDisplayName?: string) => {
    if (!firebaseUser || firebaseUser.isAnonymous) return;

    const uid = firebaseUser.uid;
    const profilePath = `users/${uid}`;
    const docRef = doc(db, 'users', uid);

    const authProvider = resolveAuthProvider(firebaseUser);
    const displayName = buildSanitizedName(firebaseUser, overrideDisplayName);
    const email = firebaseUser.email ? firebaseUser.email.trim().slice(0, MAX_EMAIL) : undefined;
    const phoneNumber = firebaseUser.phoneNumber ? firebaseUser.phoneNumber.trim().slice(0, MAX_PHONE) : undefined;
    const photoURL = firebaseUser.photoURL ? firebaseUser.photoURL.trim().slice(0, MAX_PHOTO_URL) : undefined;

    setSyncingProfile(true);
    try {
      let existingSnap;
      try {
        existingSnap = await getDoc(docRef);
      } catch (error) {
        handleFirestoreError(error, OperationType.GET, profilePath);
      }

      if (!existingSnap.exists()) {
        const newPayload: Record<string, unknown> = {
          uid,
          displayName,
          authProvider,
          role: 'operador',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };
        if (email) newPayload.email = email;
        if (phoneNumber) newPayload.phoneNumber = phoneNumber;
        if (photoURL) newPayload.photoURL = photoURL;

        try {
          await setDoc(docRef, newPayload);
        } catch (error) {
          handleFirestoreError(error, OperationType.CREATE, profilePath);
        }

        setUserProfile({
          uid,
          displayName,
          email,
          phoneNumber,
          photoURL,
          authProvider,
          role: 'operador',
        });
      } else {
        const currentData = existingSnap.data();
        const nextDisplayName = overrideDisplayName?.trim()
          ? overrideDisplayName.trim().slice(0, MAX_DISPLAY_NAME)
          : (typeof currentData.displayName === 'string' && currentData.displayName.trim()
              ? currentData.displayName.trim().slice(0, MAX_DISPLAY_NAME)
              : displayName);

        const updates: Record<string, unknown> = {};
        if (nextDisplayName !== currentData.displayName) {
          updates.displayName = nextDisplayName;
        }
        if (email && email !== currentData.email) {
          updates.email = email;
        }
        if (phoneNumber && phoneNumber !== currentData.phoneNumber) {
          updates.phoneNumber = phoneNumber;
        }
        if (photoURL && photoURL !== currentData.photoURL) {
          updates.photoURL = photoURL;
        }
        if (authProvider !== currentData.authProvider) {
          updates.authProvider = authProvider;
        }

        if (Object.keys(updates).length > 0) {
          updates.updatedAt = serverTimestamp();
          try {
            await updateDoc(docRef, updates);
          } catch (error) {
            handleFirestoreError(error, OperationType.UPDATE, profilePath);
          }
        }

        setUserProfile({
          uid,
          displayName: nextDisplayName,
          email: email || (typeof currentData.email === 'string' ? currentData.email : undefined),
          phoneNumber: phoneNumber || (typeof currentData.phoneNumber === 'string' ? currentData.phoneNumber : undefined),
          photoURL: photoURL || (typeof currentData.photoURL === 'string' ? currentData.photoURL : undefined),
          authProvider,
          role: 'operador',
        });
      }
    } finally {
      setSyncingProfile(false);
    }
  }, []);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (firebaseUser) => {
      setUser(firebaseUser);
      if (firebaseUser) {
        try {
          await syncUserProfile(firebaseUser);
        } catch (err) {
          console.error('Erro ao sincronizar perfil do usuário:', err);
          setUserProfile({
            uid: firebaseUser.uid,
            displayName: buildSanitizedName(firebaseUser),
            email: firebaseUser.email || undefined,
            phoneNumber: firebaseUser.phoneNumber || undefined,
            photoURL: firebaseUser.photoURL || undefined,
            authProvider: resolveAuthProvider(firebaseUser),
            role: 'operador',
          });
        }
      } else {
        setUserProfile(null);
      }
      setAuthReady(true);
    });

    return () => unsubscribe();
  }, [syncUserProfile]);

  const logout = useCallback(async () => {
    await signOut(auth);
    setUser(null);
    setUserProfile(null);
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        userProfile,
        authReady,
        syncingProfile,
        logout,
        syncUserProfile,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth deve ser utilizado dentro de um AuthProvider');
  }
  return ctx;
}
