// Test projects are made in the temp folder, which can sit inside a git repo (a home folder under git): git must not look above it.
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';

process.env.GIT_CEILING_DIRECTORIES = realpathSync.native(tmpdir());
