// Prints the pid and bundle id of every process that is playing sound now.
#import <CoreAudio/CoreAudio.h>
#import <Foundation/Foundation.h>
int main(void) { @autoreleasepool {
  AudioObjectPropertyAddress list = {kAudioHardwarePropertyProcessObjectList, kAudioObjectPropertyScopeGlobal, kAudioObjectPropertyElementMain};
  UInt32 size = 0; AudioObjectGetPropertyDataSize(kAudioObjectSystemObject, &list, 0, NULL, &size);
  AudioObjectID *ids = malloc(size); AudioObjectGetPropertyData(kAudioObjectSystemObject, &list, 0, NULL, &size, ids);
  for (UInt32 i = 0; i < size / sizeof(*ids); i++) {
    UInt32 on = 0, n = sizeof on; pid_t pid = 0; UInt32 np = sizeof pid; CFStringRef bundle = NULL; UInt32 nb = sizeof bundle;
    AudioObjectPropertyAddress a = {kAudioProcessPropertyIsRunningOutput, kAudioObjectPropertyScopeGlobal, kAudioObjectPropertyElementMain};
    AudioObjectGetPropertyData(ids[i], &a, 0, NULL, &n, &on);
    a.mSelector = kAudioProcessPropertyPID; AudioObjectGetPropertyData(ids[i], &a, 0, NULL, &np, &pid);
    a.mSelector = kAudioProcessPropertyBundleID; AudioObjectGetPropertyData(ids[i], &a, 0, NULL, &nb, &bundle);
    if (on) printf("%d %s\n", pid, bundle ? [(__bridge NSString *)bundle UTF8String] : "?");
  }
} }
