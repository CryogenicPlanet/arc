#import <Foundation/Foundation.h>

// The arcmod command that ArcMod has inside, as a command of the shell: a link in a folder of commands, and a shorter
// one, arc, if no other program has that name.
typedef NS_ENUM(NSInteger, ArcModCommandState) {
	ArcModCommandUnknown,       // not looked at yet, or the shell didn't say which folders it uses
	ArcModCommandLinked,        // as arcmod and arc
	ArcModCommandLinkedOnce,    // as arcmod. `place` has the other arc
	ArcModCommandNeedsPassword, // no folder that the shell uses can be changed without one
	ArcModCommandTaken,         // `place` is another program called arcmod
	ArcModCommandRemoved,
};
typedef struct {
	ArcModCommandState state;
	NSString *place;
} ArcModCommandLinks;

// /usr/local/bin, /opt/homebrew/bin and ~/.local/bin, in this order.
NSArray<NSString *> *ArcModCommandFolders(void);
// The folders that a new login shell of this user looks for commands in. Runs their shell with their own start files,
// for five seconds at most. Nil if it doesn't say.
NSArray<NSString *> *ArcModShellFolders(NSString *shell);
// Makes the links, or puts them right. It only ever replaces links to an ArcMod's own command, and the script that
// README.md had people make by hand.
ArcModCommandLinks ArcModLinkCommand(NSString *program, NSArray<NSString *> *folders, NSArray<NSString *> *shellFolders);
// Removes what ArcModLinkCommand may make, from every folder. NeedsPassword if one of them can't be changed.
ArcModCommandLinks ArcModUnlinkCommand(NSArray<NSString *> *folders);
// The same two for the first folder, as a shell script to run as an administrator. Nil if there's nothing it may do.
NSString *ArcModCommandScript(BOOL on, NSString *program, NSArray<NSString *> *folders, NSArray<NSString *> *shellFolders);
