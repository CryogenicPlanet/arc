#import <AppKit/AppKit.h>
// Answers the commands tools/live/entries.ts sends, or nil for one that isn't its own.
NSDictionary *entryAnswer(NSDictionary *request);
// The probe calls this for each context menu that would have opened.
void noteMenu(NSMenu *menu);
