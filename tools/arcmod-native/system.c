// What the arcmod program asks macOS for that its compiler has no functions for (tools/arcmod-system.ts says what each
// one is for). tools/arcmod-native/ffi.json names them to scriptc.
#include <CoreFoundation/CoreFoundation.h>
#include <fcntl.h>
#include <poll.h>
#include <pwd.h>
#include <stdint.h>
#include <string.h>
#include <sys/file.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <unistd.h>

// Copies a text without its end into `out`. Returns its length, or -1 if it doesn't fit.
static int32_t copy_out(const char *text, uint8_t *out, size_t size) {
  size_t length = strlen(text);
  if (length > size) return -1;
  memcpy(out, text, length);
  return (int32_t)length;
}

int32_t arcmod_folder(int32_t which, uint8_t *out, size_t size) {
  if (which == 0) {
    struct passwd *account = getpwuid(getuid());
    return account == NULL || account->pw_dir == NULL ? -1 : copy_out(account->pw_dir, out, size);
  }
  char path[1024];
  size_t length = confstr(_CS_DARWIN_USER_TEMP_DIR, path, sizeof path);
  return length == 0 || length > sizeof path ? -1 : copy_out(path, out, size);
}

int32_t arcmod_bundle(const uint8_t *path, size_t length, uint8_t *out, size_t size) {
  CFURLRef app = CFURLCreateFromFileSystemRepresentation(NULL, path, (CFIndex)length, true);
  CFBundleRef bundle = app == NULL ? NULL : CFBundleCreate(NULL, app);
  CFStringRef name = bundle == NULL ? NULL : CFBundleGetIdentifier(bundle);
  char text[256];
  int32_t copied = name != NULL && CFStringGetCString(name, text, sizeof text, kCFStringEncodingUTF8) ? copy_out(text, out, size) : -1;
  if (bundle != NULL) CFRelease(bundle);
  if (app != NULL) CFRelease(app);
  return copied;
}

int32_t arcmod_close_inherited(void) {
  int32_t closed = 0;
  for (int descriptor = 3; descriptor < getdtablesize(); descriptor++) if (close(descriptor) == 0) closed++;
  return closed;
}

int32_t arcmod_lock(const uint8_t *path, size_t length) {
  char name[1024];
  if (length >= sizeof name) return 0;
  memcpy(name, path, length);
  name[length] = 0;
  int file = open(name, O_CREAT | O_RDWR | O_NOFOLLOW | O_CLOEXEC, 0600);
  if (file < 0) return 0;
  if (flock(file, LOCK_EX | LOCK_NB) == 0) return 1;
  close(file);
  return 0;
}

// Marks a connection that was returned before, on the connection itself: its number can soon be another's. Nothing here
// waits to send, so this time limit does nothing else.
static const struct timeval seen = {.tv_sec = 7211, .tv_usec = 0};
// The socket that listens, which the first call finds, before anyone has connected. Afterwards a socket without a
// process at its other end is one that has gone again, and macOS doesn't tell the two apart.
static int listener = -1;
int32_t arcmod_new_peers(const uint8_t *path, size_t length, uint8_t *out, size_t size) {
  int32_t found = 0;
  for (int descriptor = 3; descriptor < getdtablesize(); descriptor++) {
    if (descriptor == listener) continue;
    struct sockaddr_un name = {0};
    socklen_t name_size = sizeof name;
    if (getsockname(descriptor, (struct sockaddr *)&name, &name_size) != 0 || name.sun_family != AF_UNIX) continue;
    if (strnlen(name.sun_path, sizeof name.sun_path) != length || memcmp(name.sun_path, path, length) != 0) continue;
    if (listener < 0) {
      listener = descriptor;
      return 0;
    }
    struct timeval mark = {0};
    socklen_t mark_size = sizeof mark;
    if (getsockopt(descriptor, SOL_SOCKET, SO_SNDTIMEO, &mark, &mark_size) == 0 && mark.tv_sec == seen.tv_sec) continue;
    if ((size_t)(found + 1) * sizeof(int32_t) > size) return -1;
    // One whose process can't be told counts as nobody's, and so does one that can't be marked.
    pid_t peer = 0;
    socklen_t peer_size = sizeof peer;
    if (getsockopt(descriptor, SOL_LOCAL, LOCAL_PEERPID, &peer, &peer_size) != 0) peer = 0;
    if (setsockopt(descriptor, SOL_SOCKET, SO_SNDTIMEO, &seen, sizeof seen) != 0) peer = 0;
    memcpy(out + (size_t)found * sizeof(int32_t), &peer, sizeof(int32_t));
    found++;
  }
  return found;
}

// macOS only says so if it's also asked about room to write.
int32_t arcmod_reader_gone(void) {
  struct pollfd output = {.fd = STDOUT_FILENO, .events = POLLOUT};
  return poll(&output, 1, 0) == 1 && (output.revents & POLLHUP) != 0;
}

int32_t arcmod_tools_enabled(const uint8_t *bundle, size_t length) {
  CFStringRef app = CFStringCreateWithBytes(NULL, bundle, (CFIndex)length, kCFStringEncodingUTF8, false);
  if (app == NULL) return 0;
  CFPreferencesAppSynchronize(app);
  Boolean found = false;
  Boolean on = CFPreferencesGetAppBooleanValue(CFSTR("ArcModAgentToolsEnabled"), app, &found);
  CFRelease(app);
  return !found || on;
}
