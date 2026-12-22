#import <Foundation/Foundation.h>

// The feature flags ArcMod always sets.
NSDictionary<NSString *, NSString *> *ArcModFlagOverrides(void);
// Saves those flags, and only those. Flags given with -transientFeatureFlagOverrides count for this launch only, and
// ArcMod's own win where both set one.
void ArcModApplyFlagOverrides(NSUserDefaults *defaults);
