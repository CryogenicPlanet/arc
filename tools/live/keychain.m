// A Keychain that's made up here, for the starts that harness.ts gives one. The test app then takes its key the way the
// everyday app does, instead of Chromium's test key: it's the same key, so a profile opens either way. With an error number
// in ARCMOD_LIVE_KEYCHAIN the Keychain answers that instead, as when a person clicks Deny. With errSecItemNotFound it has no
// key and doesn't save one. Nothing reaches the real one.
#import <Foundation/Foundation.h>
#import <Security/Security.h>
#import <objc/runtime.h>
#pragma clang diagnostic ignored "-Wdeprecated-declarations"

static const char *key = "mock_password"; // tools/oscrypt.ts's TEST_KEY_PASSWORD

static OSStatus asked(BOOL forKey) {
  if (!forKey) return errSecItemNotFound;
  int error = atoi(getenv("ARCMOD_LIVE_KEYCHAIN") ?: "-25293");
  NSLog(@"made-up Keychain: asked for the key, %@", error ? [NSString stringWithFormat:@"answered %d", error] : @"gave it");
  return error;
}

static OSStatus saved(void) { return atoi(getenv("ARCMOD_LIVE_KEYCHAIN") ?: "0") == errSecItemNotFound ? errSecAuthFailed : errSecSuccess; }

static OSStatus copyItem(CFDictionaryRef query, CFTypeRef *result) {
  NSDictionary *wanted = (__bridge NSDictionary *)query;
  if (result) *result = NULL;
  OSStatus status = asked([wanted[(__bridge id)kSecAttrService] hasSuffix:@"Safe Storage"]);
  if (status != errSecSuccess || !result) return status;
  NSData *data = [NSData dataWithBytes:key length:strlen(key)];
  *result = [wanted[(__bridge id)kSecReturnAttributes] boolValue] ? CFBridgingRetain(@{(__bridge id)kSecValueData: data}) : CFBridgingRetain(data);
  return errSecSuccess;
}
static OSStatus addItem(CFDictionaryRef attributes, CFTypeRef *result) { if (result) *result = NULL; return saved(); }
static OSStatus updateItem(CFDictionaryRef query, CFDictionaryRef changes) { return errSecItemNotFound; }
static OSStatus deleteItem(CFDictionaryRef query) { return errSecItemNotFound; }
static OSStatus findPassword(CFTypeRef keychains, UInt32 serviceLength, const char *service, UInt32 accountLength, const char *account, UInt32 *length, void **data, SecKeychainItemRef *item) {
  OSStatus status = asked([[[NSString alloc] initWithBytes:service length:serviceLength encoding:NSUTF8StringEncoding] hasSuffix:@"Safe Storage"]);
  if (status != errSecSuccess) return status;
  if (length) *length = (UInt32)strlen(key);
  if (data) *data = strdup(key);
  return errSecSuccess;
}
static OSStatus addPassword(SecKeychainRef keychain, UInt32 serviceLength, const char *service, UInt32 accountLength, const char *account, UInt32 length, const void *data, SecKeychainItemRef *item) { return saved(); }
static OSStatus allowQuestions(Boolean allowed) { return errSecSuccess; }
static OSStatus getStatus(SecKeychainRef keychain, SecKeychainStatus *status) {
  BOOL locked = atoi(getenv("ARCMOD_LIVE_KEYCHAIN") ?: "0") == errSecInteractionNotAllowed;
  *status = kSecReadPermStatus | (locked ? 0 : kSecUnlockStateStatus | kSecWritePermStatus);
  return errSecSuccess;
}

#define REPLACE(own, real) __attribute__((used, section("__DATA,__interpose"))) static struct { const void *own, *real; } replace_##own = {(const void *)own, (const void *)real}
REPLACE(copyItem, SecItemCopyMatching);
REPLACE(addItem, SecItemAdd);
REPLACE(updateItem, SecItemUpdate);
REPLACE(deleteItem, SecItemDelete);
REPLACE(findPassword, SecKeychainFindGenericPassword);
REPLACE(addPassword, SecKeychainAddGenericPassword);
REPLACE(allowQuestions, SecKeychainSetUserInteractionAllowed);
REPLACE(getStatus, SecKeychainGetStatus);

// The switch for Chromium's test key stays on the command line and is taken out here, so without this library the test app
// can't start on the real Keychain.
__attribute__((constructor)) static void useIt(void) {
  if (!getenv("ARCMOD_PROBE") || ![NSProcessInfo.processInfo.processName isEqual:@"Arc"]) return;
  SEL arguments = NSSelectorFromString(@"argv");
  Method method = class_getInstanceMethod(NSClassFromString(@"ArcBrowserApplicationConfiguration"), arguments);
  if (!method) return; // the test key stays
  NSArray *(*original)(id, SEL) = (void *)method_getImplementation(method);
  method_setImplementation(method, imp_implementationWithBlock(^NSArray *(id configuration) {
    SecKeychainSetUserInteractionAllowed(false); // the real one, in case something gets past the functions above; it starts threads, see probe.m
    NSLog(@"made-up Keychain: in use");
    return [original(configuration, arguments) filteredArrayUsingPredicate:[NSPredicate predicateWithFormat:@"SELF != '--use-mock-keychain'"]];
  }));
}
