import { getApps, initializeApp, type App } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import firebaseConfig from '../../firebase-applet-config.json';

let cachedApp: App | null = null;
let cachedDb: Firestore | null = null;

export function getFirebaseAdminApp(): App {
  if (!cachedApp) {
    if (
      !firebaseConfig?.projectId ||
      firebaseConfig.projectId === 'remixed-project-id'
    ) {
      throw new Error(
        'Firebase Admin SDK cannot initialize: invalid or unprovisioned projectId in firebase-applet-config.json.'
      );
    }
    cachedApp =
      getApps().length > 0
        ? getApps()[0]
        : initializeApp({
            projectId: firebaseConfig.projectId,
          });
  }
  return cachedApp;
}

export function getAdminAuth() {
  return getAuth(getFirebaseAdminApp());
}

export function getAdminFirestore(): Firestore {
  if (!cachedDb) {
    cachedDb = getFirestore(
      getFirebaseAdminApp(),
      firebaseConfig.firestoreDatabaseId
    );
    cachedDb.settings({ ignoreUndefinedProperties: true });
  }
  return cachedDb;
}
