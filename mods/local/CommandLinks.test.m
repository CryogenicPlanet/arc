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
		ArcModCommandLinks links = ArcModLinkCommand(program, folders, folders);
		Require(links.state == ArcModCommandLinked && [links.place isEqualToString:folders[0]], "the first folder isn't used");
		Require([Link(at(folders[0], @"arcmod")) isEqualToString:program] && [Link(at(folders[0], @"arc")) isEqualToString:@"arcmod"], "the links are wrong");
		Require(ArcModLinkCommand(program, folders, folders).state == ArcModCommandLinked, "a second launch changes something");
		// ArcMod moved. The old link leads nowhere.
		Require(ArcModLinkCommand(@"/Else/ArcMod.app/Contents/Helpers/arcmod", folders, folders).state == ArcModCommandLinked, "a moved ArcMod keeps the old link");
		Require([Link(at(folders[0], @"arcmod")) isEqualToString:@"/Else/ArcMod.app/Contents/Helpers/arcmod"], "the link still leads to the old place");
		// Another arc that came later wins.
		Write(at(folders[2], @"arc"), @"other");
		links = ArcModLinkCommand(program, folders, folders);
		Require(links.state == ArcModCommandLinkedOnce && [links.place isEqualToString:at(folders[2], @"arc")] && !Link(at(folders[0], @"arc")), "another arc has to share its name");
		Require(ArcModUnlinkCommand(folders).state == ArcModCommandRemoved && [Files() contentsOfDirectoryAtPath:folders[0] error:NULL].count == 0, "the links stay");
		Require([[NSString stringWithContentsOfFile:at(folders[2], @"arc") encoding:NSUTF8StringEncoding error:NULL] isEqualToString:@"other"], "another program's arc was touched");

		// The first folder isn't the shell's, and the second can't be changed.
		folders = fresh();
		chmod(folders[1].fileSystemRepresentation, 0555);
		links = ArcModLinkCommand(program, folders, @[@"/usr/bin", folders[1], folders[2]]);
		Require(links.state == ArcModCommandLinked && [links.place isEqualToString:folders[2]], "it doesn't take the first folder that works");
		folders = fresh();
		chmod(folders[0].fileSystemRepresentation, 0555);
		Require(ArcModLinkCommand(program, folders, @[folders[0]]).state == ArcModCommandNeedsPassword, "it doesn't say that it needs a password");
		Require(ArcModLinkCommand(program, folders, nil).state == ArcModCommandUnknown, "a shell that doesn't answer counts as an answer");
		for (NSString *folder in folders) Require([Files() contentsOfDirectoryAtPath:folder error:NULL].count == 0, "it left something behind");

		// The script and the link that people made by hand, in the last folder.
		folders = fresh();
		Write(at(folders[2], @"arcmod"), @"#!/bin/sh\nexec /Users/someone/general/arc/tools/arcmod.sh /Users/someone/.bun/bin/bun \"$@\"\n");
		symlink("arcmod", at(folders[2], @"arc").fileSystemRepresentation);
		links = ArcModLinkCommand(program, folders, folders);
		Require(links.state == ArcModCommandLinked && [links.place isEqualToString:folders[2]] && [Link(at(folders[2], @"arcmod")) isEqualToString:program], "the script made by hand isn't replaced where it is");
		Require([Files() contentsOfDirectoryAtPath:folders[0] error:NULL].count == 0, "there are two of them now");
		Require(ArcModUnlinkCommand(folders).state == ArcModCommandRemoved && [Files() contentsOfDirectoryAtPath:folders[2] error:NULL].count == 0, "turning it off leaves a link");

		// Anything else called arcmod stays.
		for (NSString *text in @[@"#!/bin/sh\necho mine\n", @"#!/bin/sh\nexec /a/tools/arcmod.sh /b/bun \"$@\"\nrm -rf /\n", @"#!/bin/sh\nexec /a;x/tools/arcmod.sh /b/bun \"$@\"\n", @"x\n#!/bin/sh\nexec /a/tools/arcmod.sh /b/bun \"$@\"\n"]) {
			folders = fresh();
			Write(at(folders[1], @"arcmod"), text);
			symlink("arcmod", at(folders[1], @"arc").fileSystemRepresentation);
			links = ArcModLinkCommand(program, folders, folders);
			Require(links.state == ArcModCommandTaken && [links.place isEqualToString:at(folders[1], @"arcmod")], "another program called arcmod isn't noticed");
			Require(!ArcModCommandScript(YES, program, folders, folders), "a password would replace it");
			Require(ArcModUnlinkCommand(folders).state == ArcModCommandRemoved && !ArcModCommandScript(NO, program, folders, folders), "it would be removed");
			Require([[NSString stringWithContentsOfFile:at(folders[1], @"arcmod") encoding:NSUTF8StringEncoding error:NULL] isEqualToString:text] && Link(at(folders[1], @"arc")), "another program was touched");
		}
		folders = fresh();
		symlink("/opt/other/arcmod", at(folders[0], @"arcmod").fileSystemRepresentation);
		Require(ArcModLinkCommand(program, folders, folders).state == ArcModCommandTaken, "a link to something else isn't noticed");

		// What a password would do. It needs none here.
		folders = @[at(folders[0], @"new/bin"), folders[1]];
		Require(Run(ArcModCommandScript(YES, program, folders, folders)), "the script fails");
		Require([Link(at(folders[0], @"arcmod")) isEqualToString:program] && [Link(at(folders[0], @"arc")) isEqualToString:@"arcmod"], "the script makes other links");
		NSString *script = ArcModCommandScript(YES, program, folders, folders);
		Require(Run(script), "it can't put its own links right");
		Require(Run(ArcModCommandScript(NO, program, folders, folders)) && [Files() contentsOfDirectoryAtPath:folders[0] error:NULL].count == 0, "the script doesn't remove them");
		Write(at(folders[0], @"arcmod"), @"somebody was faster");
		Require(!Run([script substringFromIndex:[script rangeOfString:@"/bin/mkdir"].location]), "it replaces what came meanwhile");

		// The shell's folders, with start files that talk, and one that never ends.
		NSString *shell = at(root, @"shell");
		Write(shell, @"#!/bin/sh\necho hello\nPATH=\"$PATH:/some where/bin:relative:$HOME/x/\"; export PATH; shift; exec /bin/sh \"$@\"\n");
		chmod(shell.fileSystemRepresentation, 0755);
		NSArray<NSString *> *found = ArcModShellFolders(shell);
		Require([found containsObject:@"/usr/bin"] && [found containsObject:@"/some where/bin"] && ![found containsObject:@"relative"] && [found containsObject:[NSHomeDirectory() stringByAppendingPathComponent:@"x"]], "it reads other folders than the shell's");
		Require([ArcModShellFolders(@"/bin/zsh") containsObject:@"/usr/bin"], "zsh doesn't answer");
		Write(shell, @"#!/bin/sh\nsleep 60\n");
		CFAbsoluteTime began = CFAbsoluteTimeGetCurrent();
		Require(!ArcModShellFolders(shell) && CFAbsoluteTimeGetCurrent() - began < 8, "a shell that hangs holds it up");
		Write(shell, @"#!/bin/sh\necho hello\n");
		Require(!ArcModShellFolders(shell), "a shell without an answer counts as one");
		puts("Command links: made, moved and removed, and no other program touched.");
	}
	return 0;
}
