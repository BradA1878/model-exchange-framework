/**
 * Copyright 2024 Brad Anderson
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 *
 * @author Brad Anderson <BradA1878@pm.me>
 * @repository https://github.com/BradA1878/model-exchange-framework
 * @documentation https://mxf-dev.github.io/mxf/
 */

/**
 * Closest callable tool names for a name the registry does not know.
 *
 * A model that sends a misspelled or garbled tool name is told which tools it
 * may have meant. The candidates are the tools the agent can actually call, so
 * the list never names a tool the agent could not discover. A candidate
 * qualifies by a small edit distance (a misspelling: `task_compete`) or by
 * sharing every underscore-separated segment of the shorter name (`agent` for
 * `agent_list`). A name unlike every candidate gets no suggestion at all rather
 * than the nearest arbitrary tool.
 */

/** Edit distance that still reads as a misspelling of the same name. */
const MAX_EDIT_DISTANCE = 2;

/** Levenshtein distance between two lower-cased names. */
const editDistance = (a: string, b: string): number => {
    if (a === b) return 0;
    if (a.length === 0) return b.length;
    if (b.length === 0) return a.length;
    let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
    for (let i = 1; i <= a.length; i++) {
        const current = [i];
        for (let j = 1; j <= b.length; j++) {
            const substitution = previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1);
            current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, substitution);
        }
        previous = current;
    }
    return previous[b.length];
};

const segmentsOf = (name: string): string[] => name.split('_').filter(segment => segment.length > 0);

/** True when every segment of the shorter name appears in the longer one. */
const sharesSegments = (requested: string[], candidate: string[]): boolean => {
    if (requested.length === 0 || candidate.length === 0) return false;
    const [shorter, longer] = requested.length <= candidate.length ? [requested, candidate] : [candidate, requested];
    const available = new Set(longer);
    return shorter.every(segment => available.has(segment));
};

/**
 * Rank the callable tool names closest to a requested name.
 * @param requested The name the agent sent
 * @param candidates Names of the tools the agent may call
 * @param limit Maximum number of names to return
 */
export const suggestToolNames = (requested: string, candidates: readonly string[], limit = 3): string[] => {
    const wanted = requested.trim().toLowerCase();
    if (wanted.length === 0) return [];
    const wantedSegments = segmentsOf(wanted);
    return candidates
        .map(name => {
            const candidate = name.toLowerCase();
            const distance = editDistance(wanted, candidate);
            const qualifies = distance <= MAX_EDIT_DISTANCE || sharesSegments(wantedSegments, segmentsOf(candidate));
            return { name, distance, qualifies };
        })
        .filter(entry => entry.qualifies)
        .sort((a, b) => a.distance - b.distance || a.name.localeCompare(b.name))
        .slice(0, limit)
        .map(entry => entry.name);
};
