import { reportSilent } from '@/src/lib/report';
import NetInfo from '@react-native-community/netinfo';
import { NativeModules, Platform } from 'react-native';
import { deriveWifiInfo } from './wifiDerive';

export interface WifiInfo {
  ipAddress: string;
  gateway: string;
  netmask: string;
  /** iOS : la passerelle est déduite du sous-réseau, pas lue sur le système. */
  gatewayIsGuess?: boolean;
}

interface LanBinderNative {
  bindWifi(): Promise<boolean>;
  unbindWifi(): Promise<boolean>;
  getWifiInfo(): Promise<WifiInfo>;
}

const native = (NativeModules as { LanBinder?: LanBinderNative }).LanBinder;

// Le module natif appelle du code Wi-Fi/JNI qui peut bloquer sans jamais
// résoudre ni rejeter sa Promise (thread natif accroché). Sans ce filet, un
// écran qui attend cette Promise (onboarding, sessions) gèle indéfiniment.
const NATIVE_CALL_TIMEOUT_MS = 5_000;

function withNativeTimeout<T>(promise: Promise<T>, scope: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => {
      setTimeout(() => reject(new Error(`${scope} timed out after ${NATIVE_CALL_TIMEOUT_MS}ms`)), NATIVE_CALL_TIMEOUT_MS);
    }),
  ]);
}

async function getWifiInfoIos(): Promise<WifiInfo | null> {
  try {
    const state = await NetInfo.fetch('wifi');
    if (state.type !== 'wifi' || !state.details) return null;
    const derived = deriveWifiInfo(state.details.ipAddress, state.details.subnet);
    return derived ? { ...derived, gatewayIsGuess: true } : null;
  } catch (e) {
    reportSilent('lan.wifi-info-ios', e);
    return null;
  }
}

export async function getWifiInfo(): Promise<WifiInfo | null> {
  if (Platform.OS === 'ios') return getWifiInfoIos();
  if (Platform.OS !== 'android' || !native) return null;
  try {
    return await withNativeTimeout(native.getWifiInfo(), 'lan.wifi-info');
  } catch (e) {
    reportSilent('lan.wifi-info', e);
    return null;
  }
}

// The LAN client pins its TCP socket to Wi-Fi; opening it toward an unreachable
// router (mobile data, or a Wi-Fi that isn't the router's) makes
// react-native-tcp-socket throw on a native thread ("No socket with id 0") and
// hard-crashes the app. So only attempt LAN when the router's host is on the
// current Wi-Fi subnet; otherwise go straight to the tunnel.
export function sameSubnet24(a: string, b: string): boolean {
  return a.split('.').slice(0, 3).join('.') === b.split('.').slice(0, 3).join('.');
}

/**
 * Runs `fn` with the app's sockets pinned to Wi-Fi, so LAN requests reach the
 * router even when its Wi-Fi has no internet (Android would otherwise route
 * over cellular). No-op on platforms/builds without the native module.
 */
export async function withWifi<T>(fn: () => Promise<T>): Promise<T> {
  if (Platform.OS !== 'android' || !native) return fn();
  try {
    await withNativeTimeout(native.bindWifi(), 'lan.bind-wifi');
  } catch (e) {
    // Try the request on the default network anyway, but keep the trace.
    reportSilent('lan.bind-wifi', e);
  }
  try {
    return await fn();
  } finally {
    try {
      await withNativeTimeout(native.unbindWifi(), 'lan.unbind-wifi');
    } catch (e) {
      reportSilent('lan.unbind-wifi', e);
    }
  }
}
