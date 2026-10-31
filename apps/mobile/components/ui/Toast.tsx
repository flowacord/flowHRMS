import React, {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { StyleSheet, View, Text, TouchableOpacity, Animated } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  CheckCircle2,
  AlertCircle,
  AlertTriangle,
  Clock,
  Info,
  WifiOff,
} from 'lucide-react-native';

export type ToastVariant = 'neutral' | 'success' | 'info' | 'error' | 'offline' | 'warning' | 'pending';

export interface ToastInput {
  variant: ToastVariant;
  title?: string;
  description?: string;
  message: string;
  action?: { label: string; onClick: () => void };
  duration?: number;
}

interface ToastItem extends ToastInput {
  id: number;
}

export type ToastAction = { label: string; onClick: () => void };

export type ToastFn = (
  titleOrMessage: string,
  descOrAction?: string | ToastAction,
  action?: ToastAction
) => void;

interface ToastContextValue {
  show: (t: ToastInput) => void;
  success: ToastFn;
  error: ToastFn;
  warning: ToastFn;
  pending: ToastFn;
  info: ToastFn;
  offline: ToastFn;
}

const ToastContext = createContext<ToastContextValue | null>(null);

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) {
    throw new Error('useToast must be used inside <ToastProvider>');
  }
  return ctx;
}

const DEFAULT_DURATIONS: Record<ToastVariant, number> = {
  success: 3000,
  neutral: 3200,
  info: 3600,
  offline: 4000,
  warning: 4000,
  pending: 4000,
  error: 4500,
};

/**
 * One colour per meaning: green for done, red for failed, amber for
 * caution or waiting, indigo (the brand) for information, slate for offline.
 * The disc is solid with a white icon; the button is a soft tint of it.
 */
const VARIANTS: Record<
  ToastVariant,
  { disc: string; tint: string; tintText: string; Icon: typeof Info }
> = {
  success: { disc: '#16A34A', tint: '#E8F7EE', tintText: '#15803D', Icon: CheckCircle2 },
  error: { disc: '#DC2626', tint: '#FDECEC', tintText: '#B91C1C', Icon: AlertCircle },
  warning: { disc: '#D97706', tint: '#FEF3E2', tintText: '#B45309', Icon: AlertTriangle },
  pending: { disc: '#D97706', tint: '#FEF3E2', tintText: '#B45309', Icon: Clock },
  offline: { disc: '#64748B', tint: '#F1F5F9', tintText: '#334155', Icon: WifiOff },
  info: { disc: '#6366F1', tint: '#EEF0FF', tintText: '#4F46E5', Icon: Info },
  neutral: { disc: '#6366F1', tint: '#EEF0FF', tintText: '#4F46E5', Icon: Info },
};

const includesAny = (text: string, words: string[]) => words.some((w) => text.includes(w));

const CONNECTION_WORDS = [
  'network', 'internet', 'offline', 'connection', 'connect to', 'reach server', 'reach the server',
  'could not reach', 'failed to fetch', 'econnrefused', 'enotfound', 'socket hang up', 'timed out', 'timeout',
];
const SESSION_WORDS = ['unauthorized', 'unauthorised', 'jwt', 'token expired', 'session expired', 'not signed in'];
const ACCESS_WORDS = ['forbidden', 'status 403', 'error 403', 'not permitted'];
const RATE_WORDS = ['rate limit', 'status 429', 'error 429'];
/** Signs a message was written for developers, not for the person using the app. */
const TECHNICAL_WORDS = [
  'exception', 'typeerror', 'referenceerror', 'syntaxerror', 'rangeerror', 'undefined', 'null', 
  'stack', 'prisma', 'sql', 'database', 'supabase', 'cloudinary', 'jwt', 'json', 'unexpected token',
  'constraint', 'violates', 'foreign key', 'p2002', 'p2025', 'status code', 'http',
  'internal server', 'status 500', 'error 500', 'status 502', 'status 503', 'status 504',
  '[object', '{', '}', '=>', '.ts:', '.js:', 'server rejected', 'signature', 'string to sign', 'stale request',
];

/**
 * The one short line a toast shows. Errors and warnings never reach the
 * person in technical words: anything that reads like a developer message
 * becomes a plain, generic sentence.
 */
function friendlyMessage(variant: ToastVariant, rawTitle: string, rawDesc?: string): string {
  let title = (rawTitle || '').trim();
  let desc = (rawDesc || '').trim();
  if (!desc && title.includes(' • ')) {
    const [head, ...rest] = title.split(' • ');
    title = head.trim();
    desc = rest.join(' • ').trim();
  }

  if (variant !== 'success' && variant !== 'info' && variant !== 'neutral') {
    const text = `${title} ${desc}`.toLowerCase();
    if (includesAny(text, CONNECTION_WORDS)) return "You're offline or the connection dropped. Please try again.";
    if (includesAny(text, SESSION_WORDS)) return 'Your session has ended. Please sign in again.';
    if (includesAny(text, ACCESS_WORDS)) return "You don't have access to do this.";
    if (includesAny(text, RATE_WORDS)) return 'Too many tries. Please wait a moment and try again.';
    if (includesAny(text, TECHNICAL_WORDS)) return 'Something went wrong. Please try again.';
  }

  // The description is the sentence; the title is the fallback.
  const message = desc || title || (variant === 'success' ? 'Done.' : 'Something went wrong. Please try again.');
  return message.length > 120 ? `${message.slice(0, 117).trimEnd()}…` : message;
}

function ToastMessageItem({
  toast,
  onDismiss,
}: {
  toast: ToastItem;
  onDismiss: (id: number) => void;
}) {
  const fadeAnim = useRef(new Animated.Value(0)).current;
  const translateY = useRef(new Animated.Value(-20)).current;

  React.useEffect(() => {
    Animated.parallel([
      Animated.timing(fadeAnim, { toValue: 1, duration: 200, useNativeDriver: true }),
      Animated.spring(translateY, { toValue: 0, friction: 9, tension: 60, useNativeDriver: true }),
    ]).start();
  }, [fadeAnim, translateY]);

  const handleDismiss = () => {
    Animated.parallel([
      Animated.timing(fadeAnim, { toValue: 0, duration: 150, useNativeDriver: true }),
      Animated.timing(translateY, { toValue: -12, duration: 150, useNativeDriver: true }),
    ]).start(() => onDismiss(toast.id));
  };

  const v = VARIANTS[toast.variant] ?? VARIANTS.info;
  const Icon = v.Icon;
  // Success toasts leave on their own; the rest offer an explicit "Got it".
  const buttonLabel = toast.action?.label ?? (toast.variant === 'success' ? null : 'Got it');

  return (
    <Animated.View
      style={[styles.toastWrapper, { opacity: fadeAnim, transform: [{ translateY }] }]}
    >
      <TouchableOpacity
        activeOpacity={0.95}
        onPress={handleDismiss}
        style={styles.toastCard}
        accessibilityRole="alert"
        accessibilityLiveRegion="polite"
        accessibilityLabel={toast.message}
      >
        <View style={[styles.disc, { backgroundColor: v.disc }]}>
          <Icon size={18} color="#FFFFFF" strokeWidth={2.2} />
        </View>

        <Text style={styles.messageText} numberOfLines={2}>
          {toast.message}
        </Text>

        {buttonLabel ? (
          <TouchableOpacity
            style={[styles.button, { backgroundColor: v.tint }]}
            onPress={() => {
              toast.action?.onClick();
              handleDismiss();
            }}
            activeOpacity={0.7}
            hitSlop={{ top: 8, bottom: 8, left: 4, right: 8 }}
          >
            <Text style={[styles.buttonText, { color: v.tintText }]}>
              {buttonLabel.toUpperCase()}
            </Text>
          </TouchableOpacity>
        ) : null}
      </TouchableOpacity>
    </Animated.View>
  );
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const insets = useSafeAreaInsets();
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const nextId = useRef(1);
  const timers = useRef<Map<number, ReturnType<typeof setTimeout>>>(new Map());

  const dismiss = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
    const timer = timers.current.get(id);
    if (timer) clearTimeout(timer);
    timers.current.delete(id);
  }, []);

  const show = useCallback(
    (input: ToastInput) => {
      const id = nextId.current++;
      const message = friendlyMessage(input.variant, input.title || input.message, input.description);
      setToasts((prev) => [...prev.slice(-1), { ...input, message, id }]); // at most 2 on screen

      const duration = input.duration ?? DEFAULT_DURATIONS[input.variant];
      if (duration > 0) {
        timers.current.set(
          id,
          setTimeout(() => {
            dismiss(id);
          }, duration)
        );
      }
    },
    [dismiss]
  );

  const makeToastFn = useCallback(
    (variant: ToastVariant): ToastFn =>
      (titleOrMessage: string, descOrAction?: string | ToastAction, action?: ToastAction) => {
        const description = typeof descOrAction === 'string' ? descOrAction : undefined;
        const actionObj = typeof descOrAction === 'object' ? descOrAction : action;
        show({ variant, title: titleOrMessage, description, message: titleOrMessage, action: actionObj });
      },
    [show]
  );

  const success = useMemo(() => makeToastFn('success'), [makeToastFn]);
  const error = useMemo(() => makeToastFn('error'), [makeToastFn]);
  const warning = useMemo(() => makeToastFn('warning'), [makeToastFn]);
  const pending = useMemo(() => makeToastFn('pending'), [makeToastFn]);
  const info = useMemo(() => makeToastFn('info'), [makeToastFn]);
  const offline = useMemo(() => makeToastFn('offline'), [makeToastFn]);

  const value = useMemo(
    () => ({ show, success, error, warning, pending, info, offline }),
    [show, success, error, warning, pending, info, offline]
  );

  return (
    <ToastContext.Provider value={value}>
      {children}
      <View
        pointerEvents="box-none"
        style={[styles.container, { top: Math.max(insets.top + 8, 16) }]}
      >
        {toasts.map((toast) => (
          <ToastMessageItem key={toast.id} toast={toast} onDismiss={dismiss} />
        ))}
      </View>
    </ToastContext.Provider>
  );
}

const styles = StyleSheet.create({
  container: {
    position: 'absolute',
    left: 16,
    right: 16,
    zIndex: 9999,
    gap: 10,
    alignItems: 'center',
  },
  toastWrapper: {
    maxWidth: 440,
    width: '100%',
    alignItems: 'center',
  },
  toastCard: {
    maxWidth: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 8,
    paddingLeft: 8,
    paddingRight: 8,
    borderRadius: 999,
    backgroundColor: '#FFFFFF',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(15, 23, 42, 0.08)',
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.1,
    shadowRadius: 16,
    elevation: 6,
  },
  disc: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  messageText: {
    flexShrink: 1,
    fontSize: 14,
    fontWeight: '500',
    lineHeight: 19,
    color: '#1F2937',
    paddingRight: 4,
  },
  button: {
    paddingVertical: 8,
    paddingHorizontal: 14,
    borderRadius: 999,
  },
  buttonText: {
    fontSize: 12.5,
    fontWeight: '700',
    letterSpacing: 0.4,
  },
});
