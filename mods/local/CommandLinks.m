// Puts the arcmod command where the shell finds it, and its skill where coding agents do. Kept apart from the app so it can be tested without it.
#import "CommandLinks.h"
#import <pwd.h>
#import <signal.h>
#import <sys/stat.h>
#import <unistd.h>

static NSString *const kCommand = @"arcmod", *const kShort = @"arc", *const kInside = @".app/Contents/Helpers/arcmod";

NSArray<NSString *> *ArcModCommandFolders(void) {
	return @[@"/usr/local/bin", @"/opt/homebrew/bin", [NSHomeDirectory() stringByAppendingPathComponent:@".local/bin"]];
}

static NSString *LinkAt(NSString *path) { return [NSFileManager.defaultManager destinationOfSymbolicLinkAtPath:path error:NULL]; }
static BOOL IsThere(NSString *path) { return access(path.fileSystemRepresentation, F_OK) == 0 || LinkAt(path) != nil; }
static NSString *Command(NSString *folder) { return [folder stringByAppendingPathComponent:kCommand]; }
static NSString *Short(NSString *folder) { return [folder stringByAppendingPathComponent:kShort]; }

// A link to the command inside an ArcMod, which may have moved since, or the script that README.md had people make:
//   #!/bin/sh
//   exec /path/to/arc/tools/arcmod.sh /path/to/bun "$@"
static BOOL IsOurs(NSString *path) {
	NSString *link = LinkAt(path);
	if (link) return [link hasSuffix:kInside];
	NSDictionary *attributes = [NSFileManager.defaultManager attributesOfItemAtPath:path error:NULL];
	if (![attributes.fileType isEqualToString:NSFileTypeRegular] || attributes.fileSize > 4096) return NO;
	NSString *text = [NSString stringWithContentsOfFile:path encoding:NSUTF8StringEncoding error:NULL];
	return text && [text rangeOfString:@"\\A#!/bin/sh\\nexec /[^\\s\"'$`;&|<>()]*/tools/arcmod\\.sh /[^\\s\"'$`;&|<>()]*/bun \"\\$@\"\\n?\\z" options:NSRegularExpressionSearch].location != NSNotFound;
}
// Only next to a command of ours: "arcmod" alone says nothing about whose link it is.
static BOOL IsOurShort(NSString *folder) { return [LinkAt(Short(folder)) isEqualToString:kCommand] && IsOurs(Command(folder)); }

static NSString *OtherProgram(NSString *(*name)(NSString *), BOOL (^isOurs)(NSString *), NSArray<NSString *> *folders, NSArray<NSString *> *shellFolders) {
	for (NSString *folder in [NSOrderedSet orderedSetWithArray:[shellFolders arrayByAddingObjectsFromArray:folders]])
		if (IsThere(name(folder)) && !isOurs(folder)) return name(folder);
	return nil;
}
static NSString *OtherCommand(NSArray<NSString *> *folders, NSArray<NSString *> *shellFolders) {
	return OtherProgram(Command, ^(NSString *folder) { return IsOurs(Command(folder)); }, folders, shellFolders);
}
static NSString *OtherShort(NSArray<NSString *> *folders, NSArray<NSString *> *shellFolders) {
	return OtherProgram(Short, ^(NSString *folder) { return IsOurShort(folder); }, folders, shellFolders);
}

NSArray<NSString *> *ArcModShellFolders(NSString *shell, NSString *home) {
	NSString *output = [NSTemporaryDirectory() stringByAppendingPathComponent:[@"arcmod-shell-" stringByAppendingString:NSUUID.UUID.UUIDString]];
	if (![NSFileManager.defaultManager createFileAtPath:output contents:nil attributes:@{NSFilePosixPermissions: @0600}]) return nil;
	NSTask *task = [NSTask new];
	task.executableURL = [NSURL fileURLWithPath:shell];
	// Start files can print something of their own, so this marks its line.
	task.arguments = @[@"-l", @"-c", @"/usr/bin/printf '\\narcmod-folders:%s\\n' \"$PATH\""];
	task.currentDirectoryURL = [NSURL fileURLWithPath:home];
	task.environment = @{@"HOME": home, @"USER": NSUserName(), @"LOGNAME": NSUserName(), @"SHELL": shell, @"TERM": @"dumb",
		@"TMPDIR": NSTemporaryDirectory(), @"PATH": @"/usr/bin:/bin:/usr/sbin:/sbin"};
	task.standardInput = NSFileHandle.fileHandleWithNullDevice;
	// A file, so a program that a start file leaves running can't hold this up.
	task.standardOutput = [NSFileHandle fileHandleForWritingAtPath:output];
	task.standardError = NSFileHandle.fileHandleWithNullDevice;
	dispatch_semaphore_t done = dispatch_semaphore_create(0);
	task.terminationHandler = ^(__unused NSTask *finished) { dispatch_semaphore_signal(done); };
	BOOL ended = [task launchAndReturnError:NULL] && dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, 5 * NSEC_PER_SEC)) == 0;
	// NSTask gives each child a process group of its own.
	if (!ended && task.processIdentifier > 1) kill(-task.processIdentifier, SIGKILL);
	NSString *said = ended ? [NSString stringWithContentsOfFile:output encoding:NSUTF8StringEncoding error:NULL] : nil;
	[NSFileManager.defaultManager removeItemAtPath:output error:NULL];
	for (NSString *line in [said componentsSeparatedByString:@"\n"].reverseObjectEnumerator) {
		if (![line hasPrefix:@"arcmod-folders:"]) continue;
		NSMutableArray<NSString *> *folders = [NSMutableArray new];
		for (NSString *folder in [[line substringFromIndex:15] componentsSeparatedByString:@":"]) if (folder.isAbsolutePath) [folders addObject:folder.stringByStandardizingPath];
		return folders;
	}
	return nil;
}

static BOOL IsFolder(NSString *path) { BOOL isFolder = NO; return [NSFileManager.defaultManager fileExistsAtPath:path isDirectory:&isFolder] && isFolder; }
static BOOL CanChange(NSString *folder) { return IsFolder(folder) && access(folder.fileSystemRepresentation, W_OK) == 0; }
// Puts a link in place of what's there, in one step. The caller has checked that it may.
static BOOL PutLink(NSString *target, NSString *path) {
	NSString *made = [path.stringByDeletingLastPathComponent stringByAppendingPathComponent:[@".arcmod-" stringByAppendingString:NSUUID.UUID.UUIDString]];
	if (symlink(target.fileSystemRepresentation, made.fileSystemRepresentation) != 0) return NO;
	if (rename(made.fileSystemRepresentation, path.fileSystemRepresentation) == 0) return YES;
	unlink(made.fileSystemRepresentation);
	return NO;
}
// arc, unless another program has that name. If one came later, ours goes.
static ArcModCommandLinks Linked(NSString *folder, NSArray<NSString *> *folders, NSArray<NSString *> *shellFolders) {
	NSString *other = OtherShort(folders, shellFolders);
	if (other && IsOurShort(folder)) unlink(Short(folder).fileSystemRepresentation);
	if (other) return (ArcModCommandLinks){ ArcModCommandLinkedOnce, other };
	BOOL isShort = IsOurShort(folder) || symlink(kCommand.fileSystemRepresentation, Short(folder).fileSystemRepresentation) == 0;
	return (ArcModCommandLinks){ isShort ? ArcModCommandLinked : ArcModCommandLinkedOnce, isShort ? folder : nil };
}

ArcModCommandLinks ArcModLinkCommand(NSString *program, NSArray<NSString *> *folders, NSArray<NSString *> *shellFolders) {
	NSString *other = OtherCommand(folders, shellFolders ?: @[]);
	if (other) return (ArcModCommandLinks){ ArcModCommandTaken, other };
	// The one there is stays where it is.
	NSString *chosen = nil;
	for (NSString *folder in folders) if (!chosen && IsOurs(Command(folder))) chosen = folder;
	if (!chosen && !shellFolders) return (ArcModCommandLinks){ ArcModCommandUnknown, nil };
	for (NSString *folder in folders) if (!chosen && [shellFolders containsObject:folder] && CanChange(folder)) chosen = folder;
	if (!chosen) return (ArcModCommandLinks){ ArcModCommandNeedsPassword, nil };
	if (![LinkAt(Command(chosen)) isEqualToString:program] && !(CanChange(chosen) && PutLink(program, Command(chosen)))) return (ArcModCommandLinks){ ArcModCommandNeedsPassword, chosen };
	return Linked(chosen, folders, shellFolders ?: @[]);
}

ArcModCommandLinks ArcModUnlinkCommand(NSArray<NSString *> *folders) {
	NSString *left = nil;
	for (NSString *folder in folders) {
		if (IsOurShort(folder)) unlink(Short(folder).fileSystemRepresentation);
		if (IsOurs(Command(folder)) && unlink(Command(folder).fileSystemRepresentation) != 0) left = folder;
	}
	return (ArcModCommandLinks){ left ? ArcModCommandNeedsPassword : ArcModCommandRemoved, left };
}

static NSString *Quoted(NSString *value) { return [NSString stringWithFormat:@"'%@'", [value stringByReplacingOccurrencesOfString:@"'" withString:@"'\\''"]]; }

NSString *ArcModCommandScript(BOOL on, NSString *program, NSArray<NSString *> *folders, NSArray<NSString *> *shellFolders) {
	NSMutableArray<NSString *> *steps = [NSMutableArray new];
	for (NSString *folder in folders) {
		if (IsOurShort(folder)) [steps addObject:[@"/bin/rm -f " stringByAppendingString:Quoted(Short(folder))]];
		if (IsOurs(Command(folder))) [steps addObject:[@"/bin/rm -f " stringByAppendingString:Quoted(Command(folder))]];
	}
	NSString *folder = folders.firstObject;
	if (on) {
		if (!folder || OtherCommand(folders, shellFolders ?: @[])) return nil;
		// ln fails if something is there by now.
		[steps addObject:[@"/bin/mkdir -p " stringByAppendingString:Quoted(folder)]];
		[steps addObject:[NSString stringWithFormat:@"/bin/ln -sh %@ %@", Quoted(program), Quoted(Command(folder))]];
		if (!OtherShort(folders, shellFolders ?: @[])) [steps addObject:[NSString stringWithFormat:@"/bin/ln -sh %@ %@", kCommand, Quoted(Short(folder))]];
	}
	return steps.count ? [steps componentsJoinedByString:@" && "] : nil;
}

BOOL ArcModCommandWorks(ArcModCommandLinks links) { return links.state == ArcModCommandLinked || links.state == ArcModCommandLinkedOnce; }

static BOOL IsOurSkill(NSString *path) {
	NSString *link = LinkAt(path);
	if ([link hasSuffix:@".app/Contents/Resources/skills/arcmod"]) return YES;
	return link.isAbsolutePath && [link hasSuffix:@"/skills/arcmod"]
		&& IsThere([link.stringByDeletingLastPathComponent.stringByDeletingLastPathComponent stringByAppendingPathComponent:@"mods/hello/ArcMod.m"]);
}

BOOL ArcModHasAgent(NSArray<NSString *> *signs) {
	for (NSString *folder in signs) if (IsFolder(folder)) return YES;
	return NO;
}
ArcModSkillState ArcModLinkSkill(NSString *skill, NSArray<NSString *> *signs, NSArray<NSString *> *places) {
	if (!ArcModHasAgent(signs)) return ArcModSkillNoAgent;
	NSString *path = places[0], *folder = path.stringByDeletingLastPathComponent;
	if (IsThere(path) && !IsOurSkill(path)) return ArcModSkillTaken;
	if (![LinkAt(path) isEqualToString:skill]) {
		[NSFileManager.defaultManager createDirectoryAtPath:folder withIntermediateDirectories:YES attributes:nil error:NULL];
		if (!CanChange(folder) || !PutLink(skill, path)) return ArcModSkillFailed;
	}
	// Only now: until then, an older link is better than none.
	ArcModUnlinkSkill(signs, [places subarrayWithRange:NSMakeRange(1, places.count - 1)]);
	return ArcModSkillLinked;
}
ArcModSkillState ArcModUnlinkSkill(NSArray<NSString *> *signs, NSArray<NSString *> *places) {
	if (!ArcModHasAgent(signs)) return ArcModSkillNoAgent;
	ArcModSkillState state = ArcModSkillRemoved;
	for (NSString *path in places) if (IsOurSkill(path) && unlink(path.fileSystemRepresentation) != 0) state = ArcModSkillFailed;
	return state;
}
