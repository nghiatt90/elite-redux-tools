#include <mgba/core/core.h>
#include <mgba/core/config.h>
#include <mgba/core/serialize.h>
#include <mgba/gba/core.h>
#include <mgba/internal/gba/gba.h>
#include <mgba-util/vfs.h>
#include <stdarg.h>
#include <mgba/core/log.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

static void nolog(struct mLogger* l, int cat, enum mLogLevel lvl, const char* fmt, va_list args) { (void) l; (void) cat; (void) lvl; (void) fmt; (void) args; }
static struct mLogger quiet = { .log = nolog };
static double now(void) {
	struct timespec t;
	clock_gettime(CLOCK_MONOTONIC, &t);
	return t.tv_sec + t.tv_nsec * 1e-9;
}

static unsigned long cfg[10];
#define MAXSLOT 64
static void* slots[MAXSLOT];

int main(int argc, char** argv) {
	if (argc < 2) {
		fprintf(stderr, "usage: harness rom [script]\n");
		return 1;
	}
	{
		char d[1024];
		strncpy(d, argv[1], 1023);
		char* sl = strrchr(d, '/');
		if (sl) { *sl = 0; if (chdir(d)) return 1; }
		if (argc > 2 && argv[2][0] != '/') { /* script relative to rom dir */ }
	}
	mLogSetDefaultLogger(&quiet);
	struct mCore* core = mCoreFind(argv[1]);
	if (!core) { fprintf(stderr, "no core\n"); return 1; }
	core->init(core);
	mCoreInitConfig(core, NULL);
	unsigned w, h;
	w = 240; h = 160;
	color_t* vbuf = malloc(w * h * sizeof(color_t));
	core->setVideoBuffer(core, vbuf, w);
	if (!mCoreLoadFile(core, argv[1])) { fprintf(stderr, "load fail\n"); return 1; }
	mCoreAutoloadSave(core);
	core->reset(core);
	size_t ssize = core->stateSize(core);
	FILE* in = argc > 2 ? fopen(argv[2], "r") : stdin;
	char line[1024];
	uint32_t keys = 0;
	long totalFrames = 0;
	double t0 = now();
	while (fgets(line, sizeof line, in)) {
		char cmd[64];
		unsigned long a = 0, b = 0, c = 0;
		char s[512];
		cmd[0] = 0; s[0] = 0;
		if (line[0] == '#' || line[0] == '\n') continue;
		sscanf(line, "%63s", cmd);
		if (!strcmp(cmd, "frames")) {
			sscanf(line, "%*s %lu", &a);
			for (unsigned long i = 0; i < a; i++) { core->setKeys(core, keys); core->runFrame(core); }
			totalFrames += a;
		} else if (!strcmp(cmd, "keys")) {
			sscanf(line, "%*s %lx", &a);
			keys = a;
		} else if (!strcmp(cmd, "tap")) {
			sscanf(line, "%*s %lx %lu %lu", &a, &b, &c);
			if (!b) b = 4;
			if (!c) c = 8;
			core->setKeys(core, a);
			for (unsigned long i = 0; i < b; i++) core->runFrame(core);
			core->setKeys(core, 0);
			for (unsigned long i = 0; i < c; i++) core->runFrame(core);
			totalFrames += b + c;
		} else if (!strcmp(cmd, "r8")) {
			sscanf(line, "%*s %lx", &a);
			printf("%08lx: %02x\n", a, core->busRead8(core, a));
		} else if (!strcmp(cmd, "r16")) {
			sscanf(line, "%*s %lx", &a);
			printf("%08lx: %04x\n", a, core->busRead16(core, a));
		} else if (!strcmp(cmd, "r32")) {
			sscanf(line, "%*s %lx", &a);
			printf("%08lx: %08x\n", a, core->busRead32(core, a));
		} else if (!strcmp(cmd, "w8")) {
			sscanf(line, "%*s %lx %lx", &a, &b);
			core->busWrite8(core, a, b);
		} else if (!strcmp(cmd, "w16")) {
			sscanf(line, "%*s %lx %lx", &a, &b);
			core->busWrite16(core, a, b);
		} else if (!strcmp(cmd, "w32")) {
			sscanf(line, "%*s %lx %lx", &a, &b);
			core->busWrite32(core, a, b);
		} else if (!strcmp(cmd, "dump")) {
			sscanf(line, "%*s %lx %lu %511s", &a, &b, s);
			FILE* f = fopen(s, "wb");
			for (unsigned long i = 0; i < b; i++) fputc(core->busRead8(core, a + i), f);
			fclose(f);
		} else if (!strcmp(cmd, "shot")) {
			sscanf(line, "%*s %511s", s);
			FILE* f = fopen(s, "wb");
			fprintf(f, "P6\n%u %u\n255\n", w, h);
			for (unsigned i = 0; i < w * h; i++) {
				color_t p = vbuf[i];
				fputc(p & 0xff, f); fputc((p >> 8) & 0xff, f); fputc((p >> 16) & 0xff, f);
			}
			fclose(f);
		} else if (!strcmp(cmd, "save")) {
			sscanf(line, "%*s %lu", &a);
			double t = now();
			if (!slots[a]) slots[a] = malloc(ssize);
			core->saveState(core, slots[a]);
			printf("save slot %lu: %.3f ms, %zu bytes\n", a, (now() - t) * 1000, ssize);
		} else if (!strcmp(cmd, "load")) {
			sscanf(line, "%*s %lu", &a);
			double t = now();
			core->loadState(core, slots[a]);
			printf("load slot %lu: %.3f ms\n", a, (now() - t) * 1000);
		} else if (!strcmp(cmd, "savefile")) {
			sscanf(line, "%*s %511s", s);
			void* st = malloc(ssize);
			core->saveState(core, st);
			FILE* f = fopen(s, "wb"); fwrite(st, 1, ssize, f); fclose(f); free(st);
		} else if (!strcmp(cmd, "loadfile")) {
			sscanf(line, "%*s %511s", s);
			void* st = malloc(ssize);
			FILE* f = fopen(s, "rb"); size_t n = fread(st, 1, ssize, f); fclose(f);
			if (n != ssize) printf("state size mismatch %zu vs %zu\n", n, ssize);
			core->loadState(core, st); free(st);
		} else if (!strcmp(cmd, "call")) {
			unsigned long fn = 0, ar[4] = {0, 0, 0, 0};
			sscanf(line, "%*s %lx %lx %lx %lx %lx", &fn, &ar[0], &ar[1], &ar[2], &ar[3]);
			struct ARMCore* cpu = core->cpu;
			int ok = 0;
			for (int i = 0; i < 3000000; i++) {
				if (cpu->cpsr.priv == MODE_SYSTEM && !cpu->halted) { ok = 1; break; }
				core->step(core);
			}
			if (!ok) { printf("call: no safe point\n"); continue; }
			uint32_t sv[16];
			for (int i = 0; i < 16; i++) sv[i] = cpu->gprs[i];
			uint32_t scpsr = cpu->cpsr.packed;
			int wasThumb = cpu->cpsr.t;
			uint32_t trap = 0x0203ff00;
			uint32_t v;
			char nm[8];
			for (int i = 0; i < 4; i++) { snprintf(nm, 8, "r%d", i); v = ar[i]; core->writeRegister(core, nm, &v); }
			v = trap | 1; core->writeRegister(core, "lr", &v);
			v = scpsr | 0x20; core->writeRegister(core, "cpsr", &v);
			v = fn & ~1UL; core->writeRegister(core, "pc", &v);
			double t = now();
			long steps = 0;
			int done = 0;
			while (steps < 200000000) {
				uint32_t pc = cpu->gprs[15] & ~1U;
				if (pc >= trap && pc < trap + 8) { done = 1; break; }
				core->step(core);
				steps++;
			}
			uint32_t ret = cpu->gprs[0];
			printf("call %lx -> r0=%08x %s steps=%ld %.2fms\n", fn, ret, done ? "ok" : "TIMEOUT", steps, (now() - t) * 1000);
			v = scpsr; core->writeRegister(core, "cpsr", &v);
			for (int i = 0; i < 13; i++) { snprintf(nm, 8, "r%d", i); v = sv[i]; core->writeRegister(core, nm, &v); }
			v = sv[13]; core->writeRegister(core, "sp", &v);
			v = sv[14]; core->writeRegister(core, "lr", &v);
			v = sv[15] - (wasThumb ? 4 : 8); core->writeRegister(core, "pc", &v);
		} else if (!strcmp(cmd, "until8")) {
			unsigned long maxf = 0;
			sscanf(line, "%*s %lx %lx %lu", &a, &b, &maxf);
			unsigned long i;
			for (i = 0; i < maxf; i++) {
				if (core->busRead8(core, a) == b) break;
				core->setKeys(core, keys); core->runFrame(core);
			}
			totalFrames += i;
			printf("until8 %lx==%lx after %lu frames%s\n", a, b, i, i == maxf ? " (TIMEOUT)" : "");
		} else if (!strcmp(cmd, "until16")) {
			unsigned long maxf = 0;
			sscanf(line, "%*s %lx %lx %lu", &a, &b, &maxf);
			unsigned long i;
			for (i = 0; i < maxf; i++) {
				if (core->busRead16(core, a) == b) break;
				core->setKeys(core, keys); core->runFrame(core);
			}
			totalFrames += i;
			printf("until16 %lx==%lx after %lu frames%s\n", a, b, i, i == maxf ? " (TIMEOUT)" : "");
		} else if (!strcmp(cmd, "until32")) {
			unsigned long maxf = 0;
			sscanf(line, "%*s %lx %lx %lu", &a, &b, &maxf);
			unsigned long i;
			for (i = 0; i < maxf; i++) {
				if (core->busRead32(core, a) == b) break;
				core->setKeys(core, keys); core->runFrame(core);
			}
			totalFrames += i;
			printf("until32 %lx==%lx after %lu frames%s\n", a, b, i, i == maxf ? " (TIMEOUT)" : "");
		} else if (!strcmp(cmd, "findcrash")) {
			unsigned long maxs = 0;
			sscanf(line, "%*s %lu", &maxs);
			struct ARMCore* cpu = core->cpu;
			uint32_t ring[64][3];
			int ri = 0, found = 0;
			for (unsigned long s = 0; s < maxs; s++) {
				uint32_t pc = cpu->gprs[15];
				if ((pc >> 24) == 0x04 || (pc >> 24) == 0x05 || (pc >> 24) == 0x06 || (pc >> 24) == 0x07) { found = 1; break; }
				ring[ri & 63][0] = pc; ring[ri & 63][1] = cpu->gprs[14]; ring[ri & 63][2] = cpu->gprs[13]; ri++;
				core->step(core);
			}
			printf("findcrash: %s\n", found ? "FOUND" : "none");
			if (found) for (int k = 0; k < 64; k++) { int j = (ri + k) & 63; printf("  pc=%08x lr=%08x sp=%08x\n", ring[j][0], ring[j][1], ring[j][2]); }
		} else if (!strcmp(cmd, "runto")) {
			// step the CPU until it is about to execute the instruction at addr a (gprs[15] is the prefetch address: +4 thumb, +8 arm)
			unsigned long maxs = 0;
			sscanf(line, "%*s %lx %lu", &a, &maxs);
			struct ARMCore* cpu = core->cpu;
			unsigned long s;
			int hit = 0;
			a &= ~1UL;
			for (s = 0; s < maxs; s++) {
				uint32_t pc = cpu->gprs[15] - (cpu->cpsr.t ? 4 : 8);
				if (pc == a) { hit = 1; break; }
				core->step(core);
			}
			printf("runto %lx %s steps=%lu\n", a, hit ? "hit" : "TIMEOUT", s);
		} else if (!strcmp(cmd, "fast")) {
			sscanf(line, "%*s %lu", &a);
			struct GBA* gba = core->board;
			gba->video.frameskip = a;
		} else if (!strcmp(cmd, "cfg")) {
			sscanf(line, "%*s %lx %lx %lx %lx %lx %lx %lx %lx %lx %lx", &cfg[0], &cfg[1], &cfg[2], &cfg[3], &cfg[4], &cfg[5], &cfg[6], &cfg[7], &cfg[8], &cfg[9]);
		} else if (!strcmp(cmd, "advance")) {
			unsigned long maxf = 0;
			sscanf(line, "%*s %lu", &maxf);
			unsigned long f;
			int code = 4; int idle = 0;
			for (f = 0; f < maxf; f++) {
				uint32_t cb2 = core->busRead32(core, cfg[4]);
				uint32_t ctrl = core->busRead32(core, cfg[0]);
				uint32_t mf = core->busRead32(core, cfg[2]);
				if (core->busRead8(core, cfg[7]) != 0 && cb2 != cfg[5]) { code = 1; break; }
				if (cb2 == cfg[9]) { code = 2; break; }
				if (ctrl == cfg[1] && mf == cfg[3]) { code = 0; break; }
				if (ctrl == cfg[8] && mf == cfg[3]) { code = 3; break; }
				if (mf == cfg[3]) idle++; else idle = 0;
				core->setKeys(core, ((f % 8) < 3 && (mf != cfg[3] || idle > 40)) ? 1 : 0);
				core->runFrame(core);
			}
			core->setKeys(core, 0);
			totalFrames += f;
			printf("adv %d %lu\n", code, f);
		} else if (!strcmp(cmd, "wblob")) {
			char hexs[2048];
			sscanf(line, "%*s %lx %2047s", &a, hexs);
			size_t n = strlen(hexs) / 2;
			for (size_t i = 0; i < n; i++) {
				unsigned v;
				sscanf(hexs + 2 * i, "%2x", &v);
				core->busWrite8(core, a + i, v);
			}
		} else if (!strcmp(cmd, "rblob")) {
			sscanf(line, "%*s %lx %lu", &a, &b);
			for (unsigned long i = 0; i < b; i++) printf("%02x", core->busRead8(core, a + i));
			printf("\n");
		} else if (!strcmp(cmd, "sync")) {
			struct ARMCore* cpu = core->cpu;
			int ok = 0;
			for (int i = 0; i < 5000000; i++) {
				if (cpu->halted && cpu->cpsr.priv == MODE_SYSTEM) { ok = 1; break; }
				core->step(core);
			}
			printf("sync %s\n", ok ? "halted" : "FAILED");
		} else if (!strcmp(cmd, "sample")) {
			struct ARMCore* cpu = core->cpu;
			for (int k = 0; k < 24; k++) {
				for (int s = 0; s < 1237; s++) core->step(core);
				printf("  pc=%08x lr=%08x sp=%08x mode=%d\n", cpu->gprs[15], cpu->gprs[14], cpu->gprs[13], cpu->cpsr.priv);
			}
		} else if (!strcmp(cmd, "regs")) {
			struct ARMCore* cpu = core->cpu;
			printf("pc=%08x mode=%d halted=%d thumb=%d\n", cpu->gprs[15], cpu->cpsr.priv, cpu->halted, cpu->cpsr.t);
		} else if (!strcmp(cmd, "time")) {
			double e = now() - t0;
			printf("time: %ld frames in %.3f s = %.1f fps\n", totalFrames, e, totalFrames / e);
		} else if (!strcmp(cmd, "echo")) {
			printf("%s", line + 5);
		} else if (!strcmp(cmd, "quit")) {
			break;
		} else {
			printf("unknown: %s", line);
		}
		fflush(stdout);
	}
	core->deinit(core);
	return 0;
}
