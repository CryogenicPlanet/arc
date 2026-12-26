// Built and run by tools/test-command-links.ts with a folder to work in, which also stands in for the home folder.
#import "CommandLinks.h"
#import <sys/stat.h>
#import <unistd.h>

static void Require(BOOL condition, const char *what) {
	if (condition) return;
	fprintf(stderr, "command links: %s\n", what);
	exit(1);
}
static NSFileManager *Files(void) { return NSFileManager.defaultManager; }
static NSString *Link(NSString *path) { return [Files() destinationOfSymbolicLinkAtPath:path error:NULL]; }
static void Write(NSString *path, NSString *text) { Require([text writeToFile:path atomically:NO encoding:NSUTF8StringEncoding error:NULL], "can't write a file"); }
static BOOL Run(NSString *script) {
	NSTask *task = [NSTask launchedTaskWithExecutableURL:[NSURL fileURLWithPath:@"/bin/sh"] arguments:@[@"-c", script] error:NULL terminationHandler:nil];
	[task waitUntilExit];
	return task.terminationStatus == 0;
}

// As after a click, with a shell that looks in these folders. Nil: it doesn't answer.
static ArcModCommandLinks Put(NSString *program, NSArray<NSString *> *folders, NSArray<NSString *> *shellFolders) {
	return ArcModLinkCommand(program, folders, YES, NO, ^{ return shellFolders; });
}
// As at a launch. `asked` counts how often it wants to know the shell's folders.
static ArcModCommandLinks Launch(NSString *program, NSArray<NSString *> *folders, BOOL wasHidden, NSArray<NSString *> *shellFolders, int *asked) {
	*asked = 0;
	return ArcModLinkCommand(program, folders, NO, wasHidden, ^{ *asked += 1; return shellFolders; });
}

int main(int argc, char **argv) {
	@autoreleasepool {
		Require(argc == 2, "needs a folder");
		NSString *root = @(argv[1]);
		NSString *program = [root stringByAppendingPathComponent:@"Arc's Mod.app/Contents/Helpers/arcmod"];
		__block int round = 0;
		// Three empty folders of commands, all of them the shell's.
		NSArray<NSString *> *(^fresh)(void) = ^{
			NSString *base = [root stringByAppendingPathComponent:[NSString stringWithFormat:@"round %d", round++]];
			NSArray *folders = @[[base stringByAppendingPathComponent:@"one"], [base stringByAppendingPathComponent:@"two"], [base stringByAppendingPathComponent:@"three"]];
			for (NSString *folder in folders) [Files() createDirectoryAtPath:folder withIntermediateDirectories:YES attributes:nil error:NULL];
			return folders;
		};
		NSString *(^at)(NSString *, NSString *) = ^(NSString *folder, NSString *name) { return [folder stringByAppendingPathComponent:name]; };

		NSArray<NSString *> *folders = fresh();
		ArcModCommandLinks links = Put(program, folders, folders);
		Require(links.state == ArcModCommandLinked && [links.place isEqualToString:folders[0]], "the first folder isn't used");
		Require([Link(at(folders[0], @"arcmod")) isEqualToString:program] && [Link(at(folders[0], @"arc")) isEqualToString:@"arcmod"], "the links are wrong");
		Require(Put(program, folders, folders).state == ArcModCommandLinked, "a second launch changes something");
		// ArcMod moved. The old link leads nowhere.
		Require(Put(@"/Else/ArcMod.app/Contents/Helpers/arcmod", folders, folders).state == ArcModCommandLinked, "a moved ArcMod keeps the old link");
		Require([Link(at(folders[0], @"arcmod")) isEqualToString:@"/Else/ArcMod.app/Contents/Helpers/arcmod"], "the link still leads to the old place");
		// Another arc that came later wins.
		Write(at(folders[2], @"arc"), @"other");
		links = Put(program, folders, folders);
		Require(links.state == ArcModCommandLinkedOnce && [links.place isEqualToString:at(folders[2], @"arc")] && !Link(at(folders[0], @"arc")), "another arc has to share its name");
		Require(ArcModUnlinkCommand(folders).state == ArcModCommandRemoved && [Files() contentsOfDirectoryAtPath:folders[0] error:NULL].count == 0, "the links stay");
		Require([[NSString stringWithContentsOfFile:at(folders[2], @"arc") encoding:NSUTF8StringEncoding error:NULL] isEqualToString:@"other"], "another program's arc was touched");

		// The first folder isn't the shell's, and the second can't be changed.
		folders = fresh();
		chmod(folders[1].fileSystemRepresentation, 0555);
		links = Put(program, folders, @[@"/usr/bin", folders[1], folders[2]]);
		Require(links.state == ArcModCommandLinked && [links.place isEqualToString:folders[2]], "it doesn't take the first folder that works");
		folders = fresh();
		chmod(folders[0].fileSystemRepresentation, 0555);
		Require(Put(program, folders, @[folders[0]]).state == ArcModCommandNeedsPassword, "it doesn't say that it needs a password");
		Require(Put(program, folders, nil).state == ArcModCommandUnknown, "a shell that doesn't answer counts as an answer");
		for (NSString *folder in folders) Require([Files() contentsOfDirectoryAtPath:folder error:NULL].count == 0, "it left something behind");

		// The script and the link that people made by hand, in the last folder.
		folders = fresh();
		Write(at(folders[2], @"arcmod"), @"#!/bin/sh\nexec /Users/someone/general/arc/tools/arcmod.sh /Users/someone/.bun/bin/bun \"$@\"\n");
		symlink("arcmod", at(folders[2], @"arc").fileSystemRepresentation);
		links = Put(program, folders, folders);
		Require(links.state == ArcModCommandLinked && [links.place isEqualToString:folders[2]] && [Link(at(folders[2], @"arcmod")) isEqualToString:program], "the script made by hand isn't replaced where it is");
		Require([Files() contentsOfDirectoryAtPath:folders[0] error:NULL].count == 0, "there are two of them now");
		Require(ArcModUnlinkCommand(folders).state == ArcModCommandRemoved && [Files() contentsOfDirectoryAtPath:folders[2] error:NULL].count == 0, "turning it off leaves a link");

		// Anything else called arcmod stays.
		for (NSString *text in @[@"#!/bin/sh\necho mine\n", @"#!/bin/sh\nexec /a/tools/arcmod.sh /b/bun \"$@\"\nrm -rf /\n", @"#!/bin/sh\nexec /a;x/tools/arcmod.sh /b/bun \"$@\"\n", @"x\n#!/bin/sh\nexec /a/tools/arcmod.sh /b/bun \"$@\"\n"]) {
			folders = fresh();
			Write(at(folders[1], @"arcmod"), text);
			symlink("arcmod", at(folders[1], @"arc").fileSystemRepresentation);
			links = Put(program, folders, folders);
			Require(links.state == ArcModCommandTaken && [links.place isEqualToString:at(folders[1], @"arcmod")], "another program called arcmod isn't noticed");
			Require(!ArcModCommandScript(YES, program, folders, folders), "a password would replace it");
			Require(ArcModUnlinkCommand(folders).state == ArcModCommandRemoved && !ArcModCommandScript(NO, program, folders, folders), "it would be removed");
			Require([[NSString stringWithContentsOfFile:at(folders[1], @"arcmod") encoding:NSUTF8StringEncoding error:NULL] isEqualToString:text] && Link(at(folders[1], @"arc")), "another program was touched");
		}
		folders = fresh();
		symlink("/opt/other/arcmod", at(folders[0], @"arcmod").fileSystemRepresentation);
		Require(Put(program, folders, folders).state == ArcModCommandTaken, "a link to something else isn't noticed");

		// A launch asks the shell only if something has to be put in place.
		int asked = 0;
		folders = fresh();
		Require(Launch(program, folders, NO, folders, &asked).state == ArcModCommandLinked && asked == 1, "the first launch doesn't ask the shell");
		Require(Launch(program, folders, NO, folders, &asked).state == ArcModCommandLinked && asked == 0, "a launch with nothing to do runs the shell's start files");
		Require(Put(program, folders, @[@"/usr/bin", folders[0]]).state == ArcModCommandLinked, "a click doesn't work");
		unlink(at(folders[0], @"arc").fileSystemRepresentation);
		Require(Launch(program, folders, NO, folders, &asked).state == ArcModCommandLinkedOnce && !asked && !Link(at(folders[0], @"arc")), "it makes arc without knowing whether another program has the name");
		Write(at(folders[1], @"arcmod"), @"other");
		Require(Launch(program, folders, NO, folders, &asked).state == ArcModCommandTaken && asked == 0, "it asks the shell although another program has the name");
		// Every link of ours is put right, because the shell takes the first it finds.
		folders = fresh();
		symlink("/Else/ArcMod.app/Contents/Helpers/arcmod", at(folders[0], @"arcmod").fileSystemRepresentation);
		symlink("/Gone/ArcMod.app/Contents/Helpers/arcmod", at(folders[2], @"arcmod").fileSystemRepresentation);
		links = Launch(program, folders, NO, @[folders[2], folders[0]], &asked);
		Require(links.state == ArcModCommandLinked && asked == 1 && [Link(at(folders[0], @"arcmod")) isEqualToString:program] && [Link(at(folders[2], @"arcmod")) isEqualToString:program], "one of two links stays dead");
		// Where the shell doesn't look, or doesn't say. A launch later knows it without asking.
		folders = fresh();
		symlink(program.fileSystemRepresentation, at(folders[0], @"arcmod").fileSystemRepresentation);
		links = Put(program, folders, @[@"/nope"]);
		Require(links.state == ArcModCommandHidden && [links.place isEqualToString:folders[0]] && ArcModCommandWorks(links), "a command that the shell can't find counts as found");
		Require(Put(program, folders, nil).state == ArcModCommandHidden, "a shell that doesn't answer counts as one that looks there");
		Require(Launch(program, folders, YES, folders, &asked).state == ArcModCommandHidden && asked == 0, "the next launch says that it's found");
		links = Put(program, folders, @[folders[1]]);
		Require(links.state == ArcModCommandLinked && [links.place isEqualToString:folders[1]], "it doesn't add one where the shell looks");
		folders = fresh();
		symlink(program.fileSystemRepresentation, at(folders[0], @"arcmod").fileSystemRepresentation);
		chmod(folders[1].fileSystemRepresentation, 0555);
		links = Put(program, folders, @[folders[1]]);
		Require(links.state == ArcModCommandNeedsPassword && [links.place isEqualToString:folders[1]], "it doesn't offer the password for a folder where the shell looks");
		// ~/.local/bin that isn't there yet needs no password.
		folders = fresh();
		NSArray<NSString *> *missing = @[folders[0], at(folders[1], @".local/bin")];
		links = Put(program, missing, @[missing[1]]);
		Require(links.state == ArcModCommandLinked && [links.place isEqualToString:missing[1]], "it wants a password for a folder that it can make");
		// Two ArcMods: the one that's there first keeps the links, unless it's in the Trash or this one is in Applications.
		folders = fresh();
		NSString *(^makeApp)(NSString *) = ^(NSString *place) {
			NSString *inside = [root stringByAppendingPathComponent:[place stringByAppendingString:@".app/Contents/Helpers/arcmod"]];
			[Files() createDirectoryAtPath:inside.stringByDeletingLastPathComponent withIntermediateDirectories:YES attributes:nil error:NULL];
			Write(inside, @"");
			return inside;
		};
		NSString *first = makeApp(@"First"), *second = makeApp(@"Second"), *trashed = makeApp(@".Trash/Third"), *installed = @"/Applications/Arc Mod Test.app/Contents/Helpers/arcmod";
		Require(Put(first, folders, folders).state == ArcModCommandLinked, "the first of two isn't linked");
		links = Launch(second, folders, NO, folders, &asked);
		Require(links.state == ArcModCommandOther && asked == 0 && [links.place isEqualToString:at(root, @"First.app")] && [Link(at(folders[0], @"arcmod")) isEqualToString:first] && ArcModCommandWorks(links), "another ArcMod takes over the links");
		Require(!ArcModCommandScript(YES, second, folders, folders), "a password would take them over");
		Require(Launch(installed, folders, NO, folders, &asked).state == ArcModCommandLinked && [Link(at(folders[0], @"arcmod")) isEqualToString:installed], "the installed ArcMod doesn't take over");
		Require(Put(trashed, folders, folders).state == ArcModCommandLinked && Launch(second, folders, NO, folders, &asked).state == ArcModCommandLinked, "one in the Trash keeps the links");

		// What a password would do. It needs none here.
		folders = fresh();
		folders = @[at(folders[0], @"new/bin"), folders[1]];
		Require(Run(ArcModCommandScript(YES, program, folders, folders)), "the script fails");
		Require([Link(at(folders[0], @"arcmod")) isEqualToString:program] && [Link(at(folders[0], @"arc")) isEqualToString:@"arcmod"], "the script makes other links");
		NSString *script = ArcModCommandScript(YES, program, folders, folders);
		Require(Run(script), "it can't put its own links right");
		Require(Run(ArcModCommandScript(NO, program, folders, folders)) && [Files() contentsOfDirectoryAtPath:folders[0] error:NULL].count == 0, "the script doesn't remove them");
		Write(at(folders[0], @"arcmod"), @"somebody was faster");
		Require(!Run([script substringFromIndex:[script rangeOfString:@"/bin/mkdir"].location]), "it replaces what came meanwhile");

		// The folder is one that the shell looks in, but never one of Homebrew's that isn't there.
		folders = fresh();
		NSArray<NSString *> *four = @[at(folders[0], @"new/bin"), at(folders[0], @"homebrew/bin"), folders[2]];
		Require([ArcModCommandScript(YES, program, four, @[folders[2]]) containsString:at(folders[2], @"arcmod")] && ![ArcModCommandScript(YES, program, four, @[folders[2]]) containsString:@"new/bin"], "the password puts it where the shell doesn't look");
		Require([ArcModCommandScript(YES, program, four, @[four[1]]) containsString:@"new/bin"] && ![ArcModCommandScript(YES, program, four, @[four[1]]) containsString:@"homebrew"], "it would make Homebrew's folder as root");
		Require([ArcModCommandScript(YES, program, four, nil) containsString:@"new/bin"], "a shell that doesn't answer gets no command at all");
		Require(![ArcModCommandScript(YES, program, four, nil) containsString:@"/bin/arc'"], "the password makes arc without knowing whether another program has the name");
		chmod(folders[2].fileSystemRepresentation, 0555);
		links = Put(program, four, @[folders[2]]);
		Require(links.state == ArcModCommandNeedsPassword && [links.place isEqualToString:folders[2]], "it doesn't say where the password puts it");
		// osascript's part. Compiling asks for nothing.
		NSString *compiled = at(root, @"question.scpt");
		NSArray<NSString *> *arguments = ArcModAdministratorArguments(@"true", @"ArcMod wants to know.");
		NSTask *compile = [NSTask launchedTaskWithExecutableURL:[NSURL fileURLWithPath:@"/usr/bin/osacompile"] arguments:[@[@"-o", compiled] arrayByAddingObjectsFromArray:[arguments subarrayWithRange:NSMakeRange(0, arguments.count - 2)]] error:NULL terminationHandler:nil];
		[compile waitUntilExit];
		Require(compile.terminationStatus == 0 && [Files() fileExistsAtPath:compiled], "AppleScript doesn't take the question for the password");
		NSString *osascript = at(root, @"osascript");
		NSString *(^asking)(NSString *) = ^(NSString *answer) {
			Write(osascript, [@"#!/bin/sh\n" stringByAppendingString:answer]);
			chmod(osascript.fileSystemRepresentation, 0755);
			return ArcModAdministratorError(osascript, arguments);
		};
		Require(!asking(@"[ \"$7\" = true ] && [ \"$8\" = 'ArcMod wants to know.' ]") && !asking(@"echo '0:1: execution error: Vom Benutzer abgebrochen. (-128)' >&2; exit 1"), "Cancel, or a yes, counts as an error");
		Require([asking(@"echo '0:1: execution error: ln: File exists (1)' >&2; exit 1") containsString:@"File exists"] && asking(@"exit 3") && ArcModAdministratorError(@"/nope", arguments), "an error isn't told");

		// The shell's folders, with start files that talk, and one that never ends.
		NSString *shell = at(root, @"shell");
		Write(shell, @"#!/bin/sh\necho hello\nPATH=\"$PATH:/some where/bin:relative:$HOME/x/\"; export PATH; shift; exec /bin/sh \"$@\"\n");
		chmod(shell.fileSystemRepresentation, 0755);
		NSArray<NSString *> *found = ArcModShellFolders(shell, NSHomeDirectory());
		Require([found containsObject:@"/usr/bin"] && [found containsObject:@"/some where/bin"] && ![found containsObject:@"relative"] && [found containsObject:[NSHomeDirectory() stringByAppendingPathComponent:@"x"]], "it reads other folders than the shell's");
		Require([ArcModShellFolders(@"/bin/zsh", NSHomeDirectory()) containsObject:@"/usr/bin"], "zsh doesn't answer");
		Write(shell, @"#!/bin/sh\nsleep 60\n");
		CFAbsoluteTime began = CFAbsoluteTimeGetCurrent();
		Require(!ArcModShellFolders(shell, NSHomeDirectory()) && CFAbsoluteTimeGetCurrent() - began < 13, "a shell that hangs holds it up");
		Write(shell, @"#!/bin/sh\necho hello\n");
		Require(!ArcModShellFolders(shell, NSHomeDirectory()), "a shell without an answer counts as one");
		// It's asked as Terminal starts it, then without the files for that. One odd byte doesn't lose the answer.
		Write(shell, @"#!/bin/sh\n[ \"$1 $2 $3\" = '-l -i -c' ] || exit 1\nPATH=/interactive; export PATH; exec /bin/sh -c \"$4\"\n");
		Require([ArcModShellFolders(shell, NSHomeDirectory()) isEqualToArray:@[@"/interactive"]], "it isn't asked as an interactive login shell");
		Write(shell, @"#!/bin/sh\n[ \"$2\" = -i ] && exit 0\nPATH=/login; export PATH; exec /bin/sh -c \"$3\"\n");
		Require([ArcModShellFolders(shell, NSHomeDirectory()) isEqualToArray:@[@"/login"]], "an interactive shell without an answer is the end of it");
		Write(shell, @"#!/bin/sh\nprintf 'caf\\351\\n'\nPATH=$(printf '/odd\\351:/fine'); export PATH; exec /bin/sh -c \"$4\"\n");
		Require([ArcModShellFolders(shell, NSHomeDirectory()) isEqualToArray:@[@"/fine"]], "one byte that isn't UTF-8 loses the answer");
		Write(shell, @"#!/bin/sh\nPATH=; export PATH; exec /bin/sh -c \"$4\"\n");
		Require(!ArcModShellFolders(shell, NSHomeDirectory()), "no folders count as an answer");
		// The skill, in an agent's folder. The folder itself is the agent's to make.
		NSString *skill = [root stringByAppendingPathComponent:@"Arc's Mod.app/Contents/Resources/skills/arcmod"], *old = @"/Else/ArcMod.app/Contents/Resources/skills/arcmod";
		NSString *agent = at(fresh()[0], @".claude"), *placed = at(agent, @"skills/arcmod");
		Require(ArcModLinkSkill(skill, @[agent], @[placed]) == ArcModSkillNoAgent && ArcModUnlinkSkill(@[agent], @[placed]) == ArcModSkillNoAgent && ![Files() fileExistsAtPath:agent], "it makes a folder for an agent that isn't there");
		[Files() createDirectoryAtPath:agent withIntermediateDirectories:NO attributes:nil error:NULL];
		Require(ArcModLinkSkill(skill, @[agent], @[placed]) == ArcModSkillLinked && [Link(placed) isEqualToString:skill], "the skill isn't linked");
		Require(ArcModLinkSkill(skill, @[agent], @[placed]) == ArcModSkillLinked, "a second launch doesn't find the skill");
		Require(ArcModUnlinkSkill(@[agent], @[placed]) == ArcModSkillRemoved && !Link(placed) && [Files() fileExistsAtPath:at(agent, @"skills")], "turning the skill off leaves it, or takes more");
		symlink(old.fileSystemRepresentation, placed.fileSystemRepresentation);
		Require(ArcModLinkSkill(skill, @[agent], @[placed]) == ArcModSkillLinked && [Link(placed) isEqualToString:skill], "a moved ArcMod keeps the old skill");
		unlink(placed.fileSystemRepresentation);
		// Made by hand, to a copy of the repository.
		NSString *copy = at(folders[1], @"arc");
		[Files() createDirectoryAtPath:at(copy, @"skills/arcmod") withIntermediateDirectories:YES attributes:nil error:NULL];
		symlink(at(copy, @"skills/arcmod").fileSystemRepresentation, placed.fileSystemRepresentation);
		Require(ArcModLinkSkill(skill, @[agent], @[placed]) == ArcModSkillTaken && ArcModUnlinkSkill(@[agent], @[placed]) == ArcModSkillRemoved && [Link(placed) isEqualToString:at(copy, @"skills/arcmod")], "another skill called arcmod was touched");
		[Files() createDirectoryAtPath:at(copy, @"mods/hello") withIntermediateDirectories:YES attributes:nil error:NULL];
		Write(at(copy, @"mods/hello/ArcMod.m"), @"");
		Require(ArcModLinkSkill(skill, @[agent], @[placed]) == ArcModSkillLinked && [Link(placed) isEqualToString:skill], "the skill linked by hand isn't replaced");
		unlink(placed.fileSystemRepresentation);
		[Files() createDirectoryAtPath:placed withIntermediateDirectories:NO attributes:nil error:NULL];
		Write(at(placed, @"SKILL.md"), @"mine");
		Require(ArcModLinkSkill(skill, @[agent], @[placed]) == ArcModSkillTaken && ArcModUnlinkSkill(@[agent], @[placed]) == ArcModSkillRemoved && [Files() fileExistsAtPath:at(placed, @"SKILL.md")], "a skill of the person's own was touched");
		[Files() removeItemAtPath:placed error:NULL];
		chmod(at(agent, @"skills").fileSystemRepresentation, 0555);
		Require(ArcModLinkSkill(skill, @[agent], @[placed]) == ArcModSkillFailed, "it doesn't say that it can't change the folder");
		// Codex's has moved: it goes to a folder that's shared by agents, and what's ours leaves the old one.
		NSString *codex = at(folders[1], @".codex"), *shared = at(folders[1], @".agents/skills/direct-browser-use"), *before = at(codex, @"skills/arcmod");
		NSArray<NSString *> *places = @[shared, before];
		Require(ArcModLinkSkill(skill, @[codex], places) == ArcModSkillNoAgent && ![Files() fileExistsAtPath:at(folders[1], @".agents")], "the shared folder is made without the agent");
		[Files() createDirectoryAtPath:at(codex, @"skills") withIntermediateDirectories:YES attributes:nil error:NULL];
		symlink(at(copy, @"skills/arcmod").fileSystemRepresentation, before.fileSystemRepresentation);
		Require(ArcModLinkSkill(skill, @[codex], places) == ArcModSkillLinked && [Link(shared) isEqualToString:skill] && !Link(before), "the skill is at the old place, or at both");
		symlink(old.fileSystemRepresentation, before.fileSystemRepresentation);
		Require(ArcModLinkSkill(skill, @[codex], places) == ArcModSkillLinked && !Link(before), "a second launch leaves the old one");
		symlink(old.fileSystemRepresentation, before.fileSystemRepresentation);
		Require(ArcModUnlinkSkill(@[codex], places) == ArcModSkillRemoved && !Link(shared) && !Link(before), "turning it off leaves one of the two");
		symlink("/my/own", before.fileSystemRepresentation);
		Require(ArcModLinkSkill(skill, @[codex], places) == ArcModSkillLinked && ArcModUnlinkSkill(@[codex], places) == ArcModSkillRemoved && [Link(before) isEqualToString:@"/my/own"], "a skill of the person's own at the old place was touched");
		unlink(before.fileSystemRepresentation);
		symlink(old.fileSystemRepresentation, before.fileSystemRepresentation);
		Write(shared, @"mine");
		Require(ArcModLinkSkill(skill, @[codex], places) == ArcModSkillTaken && Link(before), "the old one went although the new one couldn't be made");
		// The shared folder alone will do as well: pi and others use it without Codex, whose own folder isn't made then.
		NSString *home = fresh()[0], *agents = at(home, @".agents"), *only = at(agents, @"skills/direct-browser-use");
		NSArray<NSString *> *either = @[at(home, @".codex"), agents];
		Require(ArcModLinkSkill(skill, either, @[only]) == ArcModSkillNoAgent && ![Files() fileExistsAtPath:agents], "it makes the shared folder for nobody");
		[Files() createDirectoryAtPath:agents withIntermediateDirectories:YES attributes:nil error:NULL];
		Require(ArcModLinkSkill(skill, either, @[only]) == ArcModSkillLinked && [Link(only) isEqualToString:skill] && ![Files() fileExistsAtPath:either[0]], "agents without Codex don't get the skill, or Codex's folder is made");
		Require(ArcModUnlinkSkill(either, @[only]) == ArcModSkillRemoved && !Link(only), "without Codex it can't be turned off");
		// Folders of skills that lead to each other: what's an old place for one agent is another's of today.
		home = fresh()[0];
		NSString *claude = at(home, @".claude/skills/arcmod"), *codexOld = at(home, @".codex/skills/arcmod"), *today = at(home, @".agents/skills/direct-browser-use");
		for (NSString *folder in @[@".claude/skills", @".codex", @".agents/skills"]) [Files() createDirectoryAtPath:at(home, folder) withIntermediateDirectories:YES attributes:nil error:NULL];
		Require([ArcModOldPlaces(@[codexOld], @[claude, today]) isEqualToArray:@[codexOld]], "an old place isn't one any more");
		symlink("../.claude/skills", at(home, @".codex/skills").fileSystemRepresentation);
		Require(ArcModOldPlaces(@[codexOld], @[claude, today]).count == 0, "Claude's skill would go as Codex's old one");
		// Another ArcMod's skill stays while that one is there.
		NSString *theirs = makeApp(@"Fourth"), *skills = [theirs.stringByDeletingLastPathComponent.stringByDeletingLastPathComponent stringByAppendingPathComponent:@"Resources/skills/arcmod"];
		[Files() createDirectoryAtPath:skills withIntermediateDirectories:YES attributes:nil error:NULL];
		symlink(skills.fileSystemRepresentation, claude.fileSystemRepresentation);
		Require(ArcModLinkSkill(skill, @[home], @[claude]) == ArcModSkillLinked && [Link(claude) isEqualToString:skills], "another ArcMod takes over the skill");
		[Files() removeItemAtPath:at(root, @"Fourth.app") error:NULL];
		Require(ArcModLinkSkill(skill, @[home], @[claude]) == ArcModSkillLinked && [Link(claude) isEqualToString:skill], "a skill of an ArcMod that's gone stays");
		for (NSNumber *state in @[@(ArcModCommandUnknown), @(ArcModCommandNeedsPassword), @(ArcModCommandTaken), @(ArcModCommandRemoved)])
			Require(!ArcModCommandWorks((ArcModCommandLinks){ state.integerValue, nil }), "a command that isn't there counts as one");
		Require(ArcModCommandWorks((ArcModCommandLinks){ ArcModCommandLinked, nil }) && ArcModCommandWorks((ArcModCommandLinks){ ArcModCommandLinkedOnce, nil }), "a command that's there doesn't count");
		puts("Command links: made, moved and removed, also for the skill, and nothing else touched.");
	}
	return 0;
}
