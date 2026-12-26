#import <Foundation/Foundation.h>

// The arcmod command that ArcMod has inside, as a command of the shell: a link in a folder of commands, and a shorter
// one, arc, if no other program has that name. Its skill for coding agents is further down.
typedef NS_ENUM(NSInteger, ArcModCommandState) {
	ArcModCommandUnknown,       // not looked at yet
	ArcModCommandLinked,        // as arcmod and arc
	ArcModCommandLinkedOnce,    // as arcmod. `place` has the other arc
	ArcModCommandHidden,        // only in `place`, where the shell doesn't look, or hasn't said that it does
	ArcModCommandOther,         // `place` is another ArcMod, which has the links
	ArcModCommandNeedsPassword, // to put it in `place` or, with the switch off, to remove it from there
	ArcModCommandTaken,         // `place` is another program called arcmod
	ArcModCommandStuck,         // `place` is an ArcMod's command in a folder that ArcMod can't change. It leads
	                            // to something else or, with the switch off, is still there
	ArcModCommandRemoved,
};
typedef struct {
	ArcModCommandState state;
	NSString *place;
} ArcModCommandLinks;

// /usr/local/bin, /opt/homebrew/bin and ~/.local/bin, in this order.
NSArray<NSString *> *ArcModCommandFolders(void);
// The folders that a new Terminal window of this user looks for commands in. Runs their shell with their own start files,
// for five seconds at most, and once more without those for a Terminal window if it didn't answer. None if it doesn't say.
NSArray<NSString *> *ArcModShellFolders(NSString *shell, NSString *home);
// Makes the links, puts them right or, after a click, removes them, as far as that needs no password. The answer comes only
// from what's there then, what the shell last said and the switch, so a restart changes nothing about it.
// - It only ever replaces links to an ArcMod's own command, and the script that README.md had people make by hand. An
//   ArcMod that's still there keeps its links, unless this one is in /Applications.
// - What's switched off is only removed on the click. The person can have put something of their own there since.
// - `shellFolders` is what the shell last said, or nil if it was never asked. Its start files can do anything, so
//   `askShell` is only called then, after a click, or if something has to be put in place.
ArcModCommandLinks ArcModUpdateLinks(BOOL on, BOOL isClick, NSString *program, NSArray<NSString *> *folders, NSArray<NSString *> *shellFolders, NSArray<NSString *> *(^askShell)(void));
// The rest as a shell script to run as an administrator. Nil if there's nothing it may do. It only touches the first folder:
// the others are the person's own, where any program could put something else in the way.
NSString *ArcModCommandScript(BOOL on, NSString *program, NSArray<NSString *> *folders, NSArray<NSString *> *shellFolders);
// What osascript needs to ask for the password with macOS's own question and run the script.
NSArray<NSString *> *ArcModAdministratorArguments(NSString *script, NSString *question);
// Runs osascript with them. Nil if it worked or the person said no, else what went wrong.
NSString *ArcModAdministratorError(NSString *osascript, NSArray<NSString *> *arguments);

// Whether an agent that runs arcmod would find it.
BOOL ArcModCommandWorks(ArcModCommandLinks links);

// The skill, which tells a coding agent when and how to use the command: a link from a folder of skills to the one that
// ArcMod has inside, so it always fits the command. One of `signs`, such as ~/.claude, says that the agent is there.
// The link goes to the first of `places`. The others are where it may be from before (ArcModOldPlaces).
typedef NS_ENUM(NSInteger, ArcModSkillState) {
	ArcModSkillNoAgent = 1, // none of the signs, and those aren't ArcMod's to make
	ArcModSkillLinked,
	ArcModSkillTaken,       // something else has the place
	ArcModSkillFailed,      // the folder of skills can't be changed
	ArcModSkillRemoved,
};
// It only ever replaces links to an ArcMod's own skill, by the same rule as above, and those to a copy of the repository, which README.md had people
// make by hand.
BOOL ArcModHasAgent(NSArray<NSString *> *signs);
// `old` without what's also a place of today: one agent's folder of skills can be a link to another's.
NSArray<NSString *> *ArcModOldPlaces(NSArray<NSString *> *old, NSArray<NSString *> *current);
ArcModSkillState ArcModLinkSkill(NSString *skill, NSArray<NSString *> *signs, NSArray<NSString *> *places);
// Removes links to an ArcMod's own skill. `alsoTheirs`: and those that people made by hand, for a click on this very switch.
void ArcModUnlinkSkill(NSArray<NSString *> *places, BOOL alsoTheirs);
// How it is without the skill. Failed if ours is still there and can't be removed.
ArcModSkillState ArcModRemovedSkill(NSString *skill, NSArray<NSString *> *signs, NSArray<NSString *> *places);
