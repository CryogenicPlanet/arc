// How many ordinary windows a process has on screen: windows <pid>
#import <AppKit/AppKit.h>
int main(int count, char **arguments) {
  int found = 0, wanted = count > 1 ? atoi(arguments[1]) : 0;
  for (NSDictionary *window in CFBridgingRelease(CGWindowListCopyWindowInfo(kCGWindowListOptionAll, 0)))
    found += [window[@"kCGWindowOwnerPID"] intValue] == wanted && [window[@"kCGWindowLayer"] intValue] == 0 &&
      [window[@"kCGWindowIsOnscreen"] boolValue] && [window[@"kCGWindowBounds"][@"Height"] doubleValue] > 100;
  printf("%d\n", found);
  return 0;
}
