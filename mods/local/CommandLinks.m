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

// Bytes, because a start file can print anything, and one odd byte must not cost the answer.
static NSArray<NSString *> *FoldersIn(NSData *said) {
	NSData *mark = [@"\narcmod-folders:" dataUsingEncoding:NSUTF8StringEncoding], *lineEnd = [NSData dataWithBytes:"\n" length:1], *colon = [NSData dataWithBytes:":" length:1];
	NSRange found = [said rangeOfData:mark options:NSDataSearchBackwards range:NSMakeRange(0, said.length)];
	if (!said || found.location == NSNotFound) return nil;
	NSRange end = [said rangeOfData:lineEnd options:0 range:NSMakeRange(NSMaxRange(found), said.length - NSMaxRange(found))];
	if (end.location == NSNotFound) return nil;
	NSMutableArray<NSString *> *folders = [NSMutableArray new];
	for (NSUInteger start = NSMaxRange(found); start < end.location;) {
		NSRange next = [said rangeOfData:colon options:0 range:NSMakeRange(start, end.location - start)];
		NSUInteger stop = next.location == NSNotFound ? end.location : next.location;
		NSString *folder = [[NSString alloc] initWithData:[said subdataWithRange:NSMakeRange(start, stop - start)] encoding:NSUTF8StringEncoding];
		if (folder.isAbsolutePath) [folders addObject:folder.stringByStandardizingPath];
		start = stop + 1;
	}
	return folders.count ? folders : nil;
}
static NSArray<NSString *> *AskShell(NSString *shell, NSString *home, NSArray<NSString *> *kind) {
	NSString *output = [NSTemporaryDirectory() stringByAppendingPathComponent:[@"arcmod-shell-" stringByAppendingString:NSUUID.UUID.UUIDString]];
	if (![NSFileManager.defaultManager createFileAtPath:output contents:nil attributes:@{NSFilePosixPermissions: @0600}]) return nil;
	NSTask *task = [NSTask new];
	task.executableURL = [NSURL fileURLWithPath:shell];
	// Start files can print something of their own, so this marks its line.
	task.arguments = [kind arrayByAddingObjectsFromArray:@[@"-c", @"/usr/bin/printf '\\narcmod-folders:%s\\n' \"$PATH\""]];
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
	NSArray<NSString *> *folders = ended ? FoldersIn([NSData dataWithContentsOfFile:output]) : nil;
	[NSFileManager.defaultManager removeItemAtPath:output error:NULL];
	return folders;
}
// Terminal starts an interactive login shell, and many people set PATH in a file that only such a one reads.
NSArray<NSString *> *ArcModShellFolders(NSString *shell, NSString *home) { return AskShell(shell, home, @[@"-l", @"-i"]) ?: AskShell(shell, home, @[@"-l"]) ?: @[]; }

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
// The other ArcMod that a link leads to, if it's still there and has a better right to it than this one.
static NSString *OtherArcMod(NSString *path, NSString *mine) {
	NSString *link = LinkAt(path);
	if (link && !link.isAbsolutePath) link = [path.stringByDeletingLastPathComponent stringByAppendingPathComponent:link].stringByStandardizingPath;
	NSString *(^appOf)(NSString *) = ^NSString *(NSString *path) { NSRange inside = [path rangeOfString:@".app/Contents/"]; return path && inside.location != NSNotFound ? [path substringToIndex:inside.location + 4] : nil; };
	NSString *other = appOf(link), *own = appOf(mine);
	if (!other || [other isEqualToString:own] || access(link.fileSystemRepresentation, F_OK) != 0) return nil;
	return [other containsString:@"/.Trash"] || [own hasPrefix:@"/Applications/"] ? nil : other;
}

// Commands that aren't this ArcMod's to change: another program's, or another ArcMod's. Unknown if there are none.
static ArcModCommandLinks Kept(NSString *program, NSArray<NSString *> *folders, NSArray<NSString *> *shellFolders) {
	NSString *other = OtherCommand(folders, shellFolders);
	if (other) return (ArcModCommandLinks){ ArcModCommandTaken, other };
	for (NSString *folder in folders) if ((other = OtherArcMod(Command(folder), program))) return (ArcModCommandLinks){ ArcModCommandOther, other };
	return (ArcModCommandLinks){ ArcModCommandUnknown, nil };
}
static BOOL Leads(NSString *folder, NSString *program) { return [LinkAt(Command(folder)) isEqualToString:program]; }
// One of ours that leads to something else than this ArcMod. The shell passes over a link that leads nowhere.
static BOOL LeadsElsewhere(NSString *folder, NSString *program) {
	return IsOurs(Command(folder)) && !Leads(folder, program) && access(Command(folder).fileSystemRepresentation, F_OK) == 0;
}

// Whether, with the switch off, one that this ArcMod would have removed still works.
static BOOL IsLeft(NSString *folder, NSString *program) {
	return !CanChange(folder) && (Leads(folder, program) || LeadsElsewhere(folder, program)) && !OtherArcMod(Command(folder), program);
}
static ArcModCommandLinks Look(BOOL on, NSString *program, NSArray<NSString *> *folders, NSArray<NSString *> *shellFolders) {
	NSString *first = folders[0], *seen = nil, *hidden = nil;
	if (!on) {
		for (NSString *folder in folders) if (IsLeft(folder, program))
			return folder == first ? (ArcModCommandLinks){ ArcModCommandNeedsPassword, first } : (ArcModCommandLinks){ ArcModCommandStuck, Command(folder) };
		return (ArcModCommandLinks){ ArcModCommandRemoved, nil };
	}
	ArcModCommandLinks kept = Kept(program, folders, shellFolders);
	if (kept.state != ArcModCommandUnknown) return kept;
	for (NSString *folder in folders) if (LeadsElsewhere(folder, program))
		return CanChange(folder) || folder == first ? (ArcModCommandLinks){ ArcModCommandNeedsPassword, first } : (ArcModCommandLinks){ ArcModCommandStuck, Command(folder) };
	NSString *otherShort = OtherShort(folders, shellFolders);
	for (NSString *folder in folders) {
		if (!Leads(folder, program)) continue;
		if (![shellFolders containsObject:folder]) hidden = hidden ?: folder;
		else if (!otherShort && IsOurShort(folder)) return (ArcModCommandLinks){ ArcModCommandLinked, folder };
		else seen = folder;
	}
	if (seen) return (ArcModCommandLinks){ ArcModCommandLinkedOnce, otherShort };
	return hidden && ![shellFolders containsObject:first] ? (ArcModCommandLinks){ ArcModCommandHidden, hidden } : (ArcModCommandLinks){ ArcModCommandNeedsPassword, first };
}

static void Link(NSString *program, NSArray<NSString *> *folders, NSArray<NSString *> *shellFolders) {
	if (Kept(program, folders, shellFolders).state != ArcModCommandUnknown) return;
	NSString *first = folders[0], *seen = nil, *hidden = nil;
	// Each one that's there, because the shell takes the first it finds.
	for (NSString *folder in folders) if (IsOurs(Command(folder)) && !Leads(folder, program) && CanChange(folder)) PutLink(program, Command(folder));
	for (NSString *folder in folders) {
		if (!Leads(folder, program)) continue;
		if ([shellFolders containsObject:folder]) seen = seen ?: folder;
		else hidden = hidden ?: folder;
	}
	for (NSString *folder in folders) if (!seen && [shellFolders containsObject:folder] && CanChange(folder) && PutLink(program, Command(folder))) seen = folder;
	// Such as ~/.local/bin, which not everyone has.
	for (NSString *folder in folders) if (!seen && [shellFolders containsObject:folder] && !IsThere(folder)
		&& [NSFileManager.defaultManager createDirectoryAtPath:folder withIntermediateDirectories:YES attributes:nil error:NULL] && PutLink(program, Command(folder))) seen = folder;
	// Better where the shell may not look than nowhere, if it needs no password.
	if (!seen && !hidden && CanChange(first) && PutLink(program, Command(first))) hidden = first;
	// arc, unless another program has that name. If one came later, ours goes. If the shell didn't answer, nobody knows, so
	// none is made.
	NSString *folder = seen ?: hidden, *other = OtherShort(folders, shellFolders);
	if (folder && other && IsOurShort(folder)) unlink(Short(folder).fileSystemRepresentation);
	if (folder && !other && shellFolders.count && !IsThere(Short(folder))) symlink(kCommand.fileSystemRepresentation, Short(folder).fileSystemRepresentation);
}
static void Unlink(NSArray<NSString *> *folders) {
	for (NSString *folder in folders) {
		if (IsOurShort(folder)) unlink(Short(folder).fileSystemRepresentation);
		if (IsOurs(Command(folder))) unlink(Command(folder).fileSystemRepresentation);
	}
}

ArcModCommandLinks ArcModUpdateLinks(BOOL on, BOOL isClick, NSString *program, NSArray<NSString *> *folders, NSArray<NSString *> *shellFolders, NSArray<NSString *> *(^askShell)(void)) {
	if (on && (isClick || !shellFolders || Look(on, program, folders, shellFolders).state == ArcModCommandNeedsPassword)) {
		// Its start files can do anything, so not if there's nothing to put anywhere.
		ArcModCommandLinks kept = Kept(program, folders, @[]);
		if (kept.state != ArcModCommandUnknown) return kept;
		shellFolders = askShell();
	}
	if (on) Link(program, folders, shellFolders);
	else if (isClick) Unlink(folders);
	return Look(on, program, folders, shellFolders);
}

static NSString *Quoted(NSString *value) { return [NSString stringWithFormat:@"'%@'", [value stringByReplacingOccurrencesOfString:@"'" withString:@"'\\''"]]; }

// Removes it only if it's still what it is now: the question can be open for a while.
static NSString *RemoveStep(NSString *path) {
	NSString *link = LinkAt(path);
	NSString *isSame = link ? [NSString stringWithFormat:@"[ \"$(/usr/bin/readlink %@)\" = %@ ]", Quoted(path), Quoted(link)]
		: [NSString stringWithFormat:@"[ ! -L %@ ] && [ \"$(/bin/cat %@)\" = \"$(printf %%s %@)\" ]", Quoted(path), Quoted(path), Quoted([NSString stringWithContentsOfFile:path encoding:NSUTF8StringEncoding error:NULL] ?: @"")];
	return [NSString stringWithFormat:@"%@ && /bin/rm -f %@", isSame, Quoted(path)];
}
NSString *ArcModCommandScript(BOOL on, NSString *program, NSArray<NSString *> *folders, NSArray<NSString *> *shellFolders) {
	NSMutableArray<NSString *> *steps = [NSMutableArray new];
	NSString *folder = folders[0];
	if (IsOurShort(folder)) [steps addObject:RemoveStep(Short(folder))];
	if (IsOurs(Command(folder))) [steps addObject:RemoveStep(Command(folder))];
	if (on) {
		if (Kept(program, folders, shellFolders).state != ArcModCommandUnknown) return nil;
		// ln fails if something is there by now.
		[steps addObject:[@"/bin/mkdir -p " stringByAppendingString:Quoted(folder)]];
		[steps addObject:[NSString stringWithFormat:@"/bin/ln -sh %@ %@", Quoted(program), Quoted(Command(folder))]];
		if (shellFolders.count && !OtherShort(folders, shellFolders)) [steps addObject:[NSString stringWithFormat:@"/bin/ln -sh %@ %@", kCommand, Quoted(Short(folder))]];
	}
	return steps.count ? [steps componentsJoinedByString:@" && "] : nil;
}

NSArray<NSString *> *ArcModAdministratorArguments(NSString *script, NSString *question) {
	return @[@"-e", @"on run argv", @"-e", @"do shell script (item 1 of argv) with prompt (item 2 of argv) with administrator privileges", @"-e", @"end run", script, question];
}
NSString *ArcModAdministratorError(NSString *osascript, NSArray<NSString *> *arguments) {
	NSTask *task = [NSTask new];
	NSPipe *errors = [NSPipe pipe];
	task.executableURL = [NSURL fileURLWithPath:osascript];
	task.arguments = arguments;
	task.standardOutput = NSFileHandle.fileHandleWithNullDevice;
	task.standardError = errors;
	NSError *error = nil;
	if (![task launchAndReturnError:&error]) return error.localizedDescription ?: @"it couldn't be started";
	NSString *said = [[NSString alloc] initWithData:[errors.fileHandleForReading readDataToEndOfFile] encoding:NSUTF8StringEncoding] ?: @"";
	[task waitUntilExit];
	// AppleScript's number for Cancel, in every language.
	if (task.terminationStatus == 0 || [said containsString:@"(-128)"]) return nil;
	said = [said stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
	return said.length ? said : [NSString stringWithFormat:@"exit code %d", task.terminationStatus];
}

BOOL ArcModCommandWorks(ArcModCommandLinks links) {
	return links.state == ArcModCommandLinked || links.state == ArcModCommandLinkedOnce || links.state == ArcModCommandHidden || links.state == ArcModCommandOther;
}

static BOOL IsAppSkill(NSString *path) { return [LinkAt(path) hasSuffix:@".app/Contents/Resources/skills/arcmod"]; }
// Or a person's own, to a copy of the repository.
static BOOL IsOurSkill(NSString *path) {
	NSString *link = LinkAt(path);
	if (IsAppSkill(path)) return YES;
	return link.isAbsolutePath && [link hasSuffix:@"/skills/arcmod"]
		&& IsThere([link.stringByDeletingLastPathComponent.stringByDeletingLastPathComponent stringByAppendingPathComponent:@"mods/hello/ArcMod.m"]);
}

// Where a path really is, not following a link at its end.
static NSString *RealPlace(NSString *path) {
	char folder[PATH_MAX];
	if (!realpath(path.stringByDeletingLastPathComponent.fileSystemRepresentation, folder)) return path;
	return [@(folder) stringByAppendingPathComponent:path.lastPathComponent];
}
NSArray<NSString *> *ArcModOldPlaces(NSArray<NSString *> *old, NSArray<NSString *> *current) {
	NSMutableArray<NSString *> *places = [NSMutableArray new];
	for (NSString *path in old) {
		BOOL isCurrent = NO;
		for (NSString *other in current) if ([RealPlace(other) isEqualToString:RealPlace(path)]) isCurrent = YES;
		if (!isCurrent) [places addObject:path];
	}
	return places;
}

BOOL ArcModHasAgent(NSArray<NSString *> *signs) {
	for (NSString *folder in signs) if (IsFolder(folder)) return YES;
	return NO;
}
ArcModSkillState ArcModLinkSkill(NSString *skill, NSArray<NSString *> *signs, NSArray<NSString *> *places) {
	if (!ArcModHasAgent(signs)) return ArcModSkillNoAgent;
	NSString *path = places[0], *folder = path.stringByDeletingLastPathComponent;
	if (IsThere(path) && !IsOurSkill(path)) return ArcModSkillTaken;
	if (![LinkAt(path) isEqualToString:skill] && !OtherArcMod(path, skill)) {
		[NSFileManager.defaultManager createDirectoryAtPath:folder withIntermediateDirectories:YES attributes:nil error:NULL];
		if (!CanChange(folder) || !PutLink(skill, path)) return ArcModSkillFailed;
	}
	// Only now: until then, an older link is better than none.
	ArcModUnlinkSkill([places subarrayWithRange:NSMakeRange(1, places.count - 1)], NO);
	return ArcModSkillLinked;
}
void ArcModUnlinkSkill(NSArray<NSString *> *places, BOOL alsoTheirs) {
	for (NSString *path in places) if (alsoTheirs ? IsOurSkill(path) : IsAppSkill(path)) unlink(path.fileSystemRepresentation);
}
ArcModSkillState ArcModRemovedSkill(NSString *skill, NSArray<NSString *> *signs, NSArray<NSString *> *places) {
	if (!ArcModHasAgent(signs)) return ArcModSkillNoAgent;
	return [LinkAt(places[0]) isEqualToString:skill] && !CanChange(places[0].stringByDeletingLastPathComponent) ? ArcModSkillFailed : ArcModSkillRemoved;
}
