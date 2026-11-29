/* X11 helper (global key listener and paste).
 *   undertalk-x11 listen [grab <keycode> <modmask>] [xtest]
 *                               imprime "D|U <keycode> <repeat>" por cada tecla premida/solta (XInput2 raw, global).
 *                               With "grab", that key (with those modifiers) is also taken as a global shortcut, so the
 *                               focused app never sees it, and the keyboard is given back at once on every press: other
 *                               keys (the paste of text typed while the key is held) still reach the focused window.
 *                               The key's auto-repeat is cancelled at the press (see listen_mode).
 *                               "xtest" also reports faked keys and prints "G <keycode>" each time the shortcut takes
 *                               the keyboard (tests).
 *   undertalk-x11 paste [term]  envia Ctrl+V (ou Ctrl+Shift+V com "term") via XTest
 *   undertalk-x11 keycode <keysym>...  imprime o keycode de cada keysym (0 = desconhecido), um por linha
 *   undertalk-x11 fake <keysym> down|up  simula uma tecla (para testes)
 * Compilar: gcc -O2 -o undertalk-x11 undertalk-x11.c -lX11 -lXi -lXtst */
#include <X11/Xlib.h>
#include <X11/XKBlib.h>
#include <X11/extensions/XInput2.h>
#include <X11/extensions/XTest.h>
#include <X11/keysym.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

/* A shortcut another program already owns cannot be grabbed (BadAccess): the listener carries on without swallowing it. */
static int quiet_errors(Display *d, XErrorEvent *e) { (void)d; fprintf(stderr, "x error %d (request %d)\n", e->error_code, e->request_code); return 0; }

/* Auto-repeat of one key back to the default. Earlier versions switched it off while the shortcut was held (which does not
 * stop a repeat already under way, see listen_mode) and could leave it off when stopped mid-press: this undoes that. */
static void key_repeat_default(Display *d, int keycode) {
  XKeyboardControl c;
  c.key = keycode;
  c.auto_repeat_mode = AutoRepeatModeDefault;
  XChangeKeyboardControl(d, KBKey | KBAutoRepeatMode, &c);
  XFlush(d);
}

/* A key code that nothing is mapped to (the highest one), or 0 when every code means something. */
static int spare_keycode(Display *d) {
  int lo, hi, per, found = 0;
  XDisplayKeycodes(d, &lo, &hi);
  KeySym *map = XGetKeyboardMapping(d, lo, hi - lo + 1, &per);
  if (!map) return 0;
  for (int k = hi; k >= lo && !found; k--) {
    int any = 0;
    for (int i = 0; i < per; i++) if (map[(k - lo) * per + i] != NoSymbol) any = 1;
    if (!any) found = k;
  }
  XFree(map);
  return found;
}

static double now_s(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec + t.tv_nsec / 1e9; }

static int listen_mode(Display *d, int grab_code, unsigned grab_mods, int with_xtest) {
  int op, ev, err;
  if (!XQueryExtension(d, "XInputExtension", &op, &ev, &err)) { fprintf(stderr, "sem XInput\n"); return 2; }
  int major = 2, minor = 1;   /* 2.1: raw events reach us whoever holds a grab */
  if (XIQueryVersion(d, &major, &minor) != Success) { fprintf(stderr, "XInput2 indisponivel\n"); return 2; }
  unsigned char mask[XIMaskLen(XI_LASTEVENT)];
  memset(mask, 0, sizeof mask);
  XISetMask(mask, XI_RawKeyPress);
  XISetMask(mask, XI_RawKeyRelease);
  XIEventMask m = { XIAllMasterDevices, sizeof mask, mask };
  XISelectEvents(d, DefaultRootWindow(d), &m, 1);
  XFlush(d);
  /* Keys this app fakes itself (the paste, through XTest) come from the XTEST keyboard: only real keys are reported, so a
   * paste made while the dictation shortcut is held never looks like the shortcut being let go. */
  int xtest = -1, ndev = 0;
  XIDeviceInfo *devs = XIQueryDevice(d, XIAllDevices, &ndev);
  for (int i = 0; i < ndev; i++) if (devs[i].use == XISlaveKeyboard && strstr(devs[i].name, "XTEST")) xtest = devs[i].deviceid;
  if (devs) XIFreeDeviceInfo(devs);
  if (with_xtest) xtest = -1;
  if (grab_code > 0) {
    /* the shortcut with and without Caps Lock and Num Lock, as a global shortcut does */
    static const unsigned locks[] = { 0, LockMask, Mod2Mask, LockMask | Mod2Mask };
    XSetErrorHandler(quiet_errors);
    for (int i = 0; i < 4; i++) XGrabKey(d, grab_code, grab_mods | locks[i], DefaultRootWindow(d), False, GrabModeAsync, GrabModeAsync);
    key_repeat_default(d, grab_code);
  }
  int a, b, c, dd;
  int spare = grab_code > 0 && XTestQueryExtension(d, &a, &b, &c, &dd) ? spare_keycode(d) : 0;
  double tapped = 0;
  setvbuf(stdout, NULL, _IOLBF, 0);
  for (;;) {
    XEvent e;
    XNextEvent(d, &e);
    /* Our shortcut was pressed: the press is ours, and the keyboard goes straight back, so what is typed for the person
     * meanwhile lands in the window they are in.
     * While the key stays down the server repeats it 25-30 times a second, and every repeat would take the keyboard again:
     * on a real desktop that kept the X server at 90% of a core and windows stopped being redrawn for as long as the key was
     * held. Switching auto-repeat off does not stop a repeat that is already under way; the press of another key does. So one
     * tap of a key nothing is mapped to, made while the keyboard is still ours (no window sees it), ends the repeat. */
    if (e.type == KeyPress) {
      if ((int)e.xkey.keycode != grab_code) continue;   /* the spare key's own press, which came to us */
      double t = now_s();
      if (spare && t - tapped > 0.2) { tapped = t; XTestFakeKeyEvent(d, spare, True, 0); XTestFakeKeyEvent(d, spare, False, 0); }
      XUngrabKeyboard(d, CurrentTime);
      XFlush(d);
      if (with_xtest) { printf("G %d\n", grab_code); fflush(stdout); }
      continue;
    }
    if (e.xcookie.type != GenericEvent || e.xcookie.extension != op || !XGetEventData(d, &e.xcookie)) continue;
    if (e.xcookie.evtype == XI_RawKeyPress || e.xcookie.evtype == XI_RawKeyRelease) {
      XIRawEvent *r = (XIRawEvent *)e.xcookie.data;
      if (r->sourceid == xtest) { XFreeEventData(d, &e.xcookie); continue; }
      printf("%c %d %d\n", e.xcookie.evtype == XI_RawKeyPress ? 'D' : 'U', r->detail, (r->flags & XIKeyRepeat) ? 1 : 0);
      fflush(stdout);
    }
    XFreeEventData(d, &e.xcookie);
  }
}

static void key(Display *d, KeySym s, Bool down) {
  XTestFakeKeyEvent(d, XKeysymToKeycode(d, s), down, 0);
  XFlush(d);
  usleep(8000);
}

/* Is this key down right now (on the real keyboard or faked)? */
static int is_down(Display *d, const char keys[32], KeySym s) {
  KeyCode c = XKeysymToKeycode(d, s);
  return c && (keys[c / 8] & (1 << (c % 8)));
}

/* Ctrl+V (Ctrl+Shift+V in a terminal) into the focused window. The person may be holding the dictation shortcut while this
 * runs (text is typed as they speak): a held Shift, Alt or Super would turn Ctrl+V into another shortcut, so those are let go
 * for the paste and pressed again after it; a held Ctrl is used as it is and left down. */
static int paste_mode(Display *d, int term) {
  int a, b, c, dd;
  if (!XTestQueryExtension(d, &a, &b, &c, &dd)) { fprintf(stderr, "sem XTest\n"); return 2; }
  static const KeySym others[] = { XK_Shift_L, XK_Shift_R, XK_Alt_L, XK_Alt_R, XK_Super_L, XK_Super_R, XK_Meta_L, XK_Meta_R, XK_ISO_Level3_Shift };
  const int n = sizeof others / sizeof others[0];
  char keys[32];
  XQueryKeymap(d, keys);
  int held[sizeof others / sizeof others[0]];
  for (int i = 0; i < n; i++) { held[i] = is_down(d, keys, others[i]); if (held[i]) key(d, others[i], False); }
  int ctrl = is_down(d, keys, XK_Control_L) || is_down(d, keys, XK_Control_R);
  if (!ctrl) key(d, XK_Control_L, True);
  if (term) key(d, XK_Shift_L, True);
  key(d, XK_v, True);
  key(d, XK_v, False);
  if (term) key(d, XK_Shift_L, False);
  if (!ctrl) key(d, XK_Control_L, False);
  for (int i = 0; i < n; i++) if (held[i]) key(d, others[i], True);
  return 0;
}

static int keycode_mode(Display *d, int argc, char **argv) {
  for (int i = 2; i < argc; i++) {
    KeySym s = XStringToKeysym(argv[i]);
    printf("%d\n", s == NoSymbol ? 0 : (int)XKeysymToKeycode(d, s));
  }
  return 0;
}

static int fake_mode(Display *d, const char *name, const char *dir) {
  int a, b, c, dd;
  if (!XTestQueryExtension(d, &a, &b, &c, &dd)) { fprintf(stderr, "sem XTest\n"); return 2; }
  KeySym s = XStringToKeysym(name);
  if (s == NoSymbol) return 1;
  key(d, s, !strcmp(dir, "down") ? True : False);
  return 0;
}

int main(int argc, char **argv) {
  if (argc < 2) { fprintf(stderr, "uso: %s listen|paste [term]|keycode <keysym>...|fake <keysym> down|up\n", argv[0]); return 1; }
  Display *d = XOpenDisplay(NULL);
  if (!d) { fprintf(stderr, "sem DISPLAY X11\n"); return 3; }
  int grab_code = 0, with_xtest = 0; unsigned grab_mods = 0;
  if (!strcmp(argv[1], "listen")) for (int i = 2; i < argc; i++) {
    if (!strcmp(argv[i], "grab") && i + 2 < argc) { grab_code = atoi(argv[i + 1]); grab_mods = (unsigned)atoi(argv[i + 2]); i += 2; }
    else if (!strcmp(argv[i], "xtest")) with_xtest = 1;
  }
  int rc = !strcmp(argv[1], "listen") ? listen_mode(d, grab_code, grab_mods, with_xtest)
         : !strcmp(argv[1], "paste")  ? paste_mode(d, argc > 2 && !strcmp(argv[2], "term"))
         : !strcmp(argv[1], "keycode") ? keycode_mode(d, argc, argv)
         : !strcmp(argv[1], "fake") && argc > 3 ? fake_mode(d, argv[2], argv[3])
         : 1;
  XCloseDisplay(d);
  return rc;
}
