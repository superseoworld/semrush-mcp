import axios, { AxiosError, AxiosRequestConfig, AxiosResponse } from 'axios';
import NodeCache from 'node-cache';
import { config, logger } from './config.js';

// Base API URL
const SEMRUSH_API_BASE_URL = 'https://api.semrush.com/';
const TRENDS_API_BASE_URL = 'https://api.semrush.com/analytics/ta/';

// Create a cache with TTL from config
const apiCache = new NodeCache({ stdTTL: config.API_CACHE_TTL_SECONDS });

// Rate limiting implementation
class RateLimiter {
    private requestTimestamps: number[] = [];
    private rateLimit: number;

    constructor(rateLimit = config.API_RATE_LIMIT_PER_SECOND) {
        this.rateLimit = rateLimit;
    }

    private canMakeRequest(): boolean {
        const now = Date.now();
        const oneSecondAgo = now - 1000;
        
        // Remove timestamps older than 1 second
        this.requestTimestamps = this.requestTimestamps.filter(timestamp => timestamp > oneSecondAgo);
        
        // Check if we're under the rate limit
        return this.requestTimestamps.length < this.rateLimit;
    }

    private recordRequest() {
        this.requestTimestamps.push(Date.now());
    }

    public async waitForRateLimit(): Promise<void> {
        return new Promise(resolve => {
            const checkRateLimit = () => {
                if (this.canMakeRequest()) {
                    this.recordRequest();
                    resolve();
                } else {
                    // Wait 100ms and check again
                    setTimeout(checkRateLimit, 100);
                }
            };
            checkRateLimit();
        });
    }
}

const rateLimiter = new RateLimiter();

// Error handling
export class SemrushApiError extends Error {
    public status: number;
    public response?: any;

    constructor(message: string, status: number, response?: any) {
        super(message);
        this.name = 'SemrushApiError';
        this.status = status;
        this.response = response;
    }
}

export interface ApiResponse<T = any> {
    data: T;
    status: number;
    headers: any;
}

// Main API client
export class SemrushApiClient {
    private apiKey: string;

    constructor(apiKey = config.SEMRUSH_API_KEY) {
        if (!apiKey) {
            throw new Error('Semrush API key is required');
        }
        this.apiKey = apiKey;
    }

    // Make API request with caching and rate limiting
    private async makeRequest<T = any>(url: string, params: Record<string, any> = {}, options: AxiosRequestConfig = {}): Promise<ApiResponse<T>> {
        // Add API key to parameters
        const requestParams = {
            ...params,
            key: this.apiKey
        };

        // Create cache key from URL and params
        const cacheKey = `${url}:${JSON.stringify(requestParams)}`;

        // Check cache first
        const cachedResponse = apiCache.get<ApiResponse<T>>(cacheKey);
        if (cachedResponse) {
            logger.debug(`Cache hit for request: ${url}`);
            return cachedResponse;
        }

        // Wait for rate limit allowance
        await rateLimiter.waitForRateLimit();

        try {
            logger.debug(`Making request to: ${url}`);
            const response: AxiosResponse<T> = await axios({
                method: 'get',
                url,
                params: requestParams,
                ...options
            });

            const apiResponse: ApiResponse<T> = {
                data: response.data,
                status: response.status,
                headers: response.headers
            };

            // Cache successful response
            apiCache.set(cacheKey, apiResponse);
            return apiResponse;
        } catch (error: any) {
            if (error instanceof AxiosError) {
                const status = error.response?.status || 500;
                const message = error.response?.data?.error?.message || error.message;
                logger.error(`API request failed: ${message}`);
                throw new SemrushApiError(message, status, error.response?.data);
            }
            
            // Handle other types of errors
            logger.error(`Unknown error: ${error.message}`);
            throw new SemrushApiError(error.message, 500);
        }
    }

    // Analytics API methods

    // Domain Analytics
    async getDomainOverview(domain: string, database = 'us') {
        return this.makeRequest(SEMRUSH_API_BASE_URL, {
            type: 'domain_ranks',
            domain,
            database,
            export_columns: 'Db,Dn,Rk,Or,Ot,Oc,Ad,At,Ac,Sh,Sv'
        });
    }

    async getDomainOrganicKeywords(domain: string, database = 'us', limit?: number) {
        const params: Record<string, any> = {
            type: 'domain_organic',
            domain,
            database,
            export_columns: 'Ph,Po,Pp,Pd,Nq,Cp,Ur,Tr,Tc,Co,Nr,Td'
        };
        if (limit) {
            params.display_limit = limit;
        }
        return this.makeRequest(SEMRUSH_API_BASE_URL, params);
    }

    async getDomainPaidKeywords(domain: string, database = 'us', limit?: number) {
        const params: Record<string, any> = {
            type: 'domain_adwords',
            domain,
            database,
            export_columns: 'Ph,Po,Pp,Pd,Ab,Nq,Cp,Tr,Tc,Co,Nr,Td'
        };
        if (limit) {
            params.display_limit = limit;
        }
        return this.makeRequest(SEMRUSH_API_BASE_URL, params);
    }

    async getCompetitorsInOrganic(domain: string, database = 'us', limit?: number) {
        const params: Record<string, any> = {
            type: 'domain_organic_organic',
            domain,
            database,
            export_columns: 'Dn,Cr,Np,Or,Ot,Oc,Ad,At,Ac'
        };
        if (limit) {
            params.display_limit = limit;
        }
        return this.makeRequest(SEMRUSH_API_BASE_URL, params);
    }

    // Backlinks API
    async getBacklinks(target: string, limit?: number) {
        const params: Record<string, any> = {
            type: 'backlinks',
            target,
            export_columns: 'source_title,source_url,target_url,anchor,page_score,domain_score,external_num,internal_num,first_seen,last_seen'
        };
        if (limit) {
            params.display_limit = limit;
        }
        return this.makeRequest(SEMRUSH_API_BASE_URL, params);
    }

    async getBacklinksDomains(target: string, limit?: number) {
        const params: Record<string, any> = {
            type: 'backlinks_refdomains',
            target,
            export_columns: 'domain,domain_score,backlinks_num,ip,country,first_seen,last_seen'
        };
        if (limit) {
            params.display_limit = limit;
        }
        return this.makeRequest(SEMRUSH_API_BASE_URL, params);
    }

    // Keyword Analytics
    async getKeywordOverview(keyword: string, database = 'us') {
        return this.makeRequest(SEMRUSH_API_BASE_URL, {
            type: 'phrase_all',
            phrase: keyword,
            database,
            export_columns: 'Ph,Nq,Cp,Co,Nr,Td'
        });
    }

    async getRelatedKeywords(keyword: string, database = 'us', limit?: number) {
        const params: Record<string, any> = {
            type: 'phrase_related',
            phrase: keyword,
            database,
            export_columns: 'Ph,Nq,Cp,Co,Nr,Td'
        };
        if (limit) {
            params.display_limit = limit;
        }
        return this.makeRequest(SEMRUSH_API_BASE_URL, params);
    }

    // Keyword Overview for one database (vs phrase_all which is all databases)
    async getKeywordOverviewSingleDb(keyword: string, database: string) {
        return this.makeRequest(SEMRUSH_API_BASE_URL, {
            type: 'phrase_this',
            phrase: keyword,
            database,
            export_columns: 'Ph,Nq,Cp,Co,Nr,Td,In,Kd'
        });
    }

    // Batch Keyword Overview - analyze up to 100 keywords at once
    async getBatchKeywordOverview(keywords: string[], database: string) {
        return this.makeRequest(SEMRUSH_API_BASE_URL, {
            type: 'phrase_these',
            phrase: keywords.join(';'),
            database,
            export_columns: 'Ph,Nq,Cp,Co,Nr,Td,In,Kd'
        });
    }

    // Organic Results - domains ranking in Google's top 100 for a keyword
    async getKeywordOrganicResults(keyword: string, database: string, limit?: number) {
        const params: Record<string, any> = {
            type: 'phrase_organic',
            phrase: keyword,
            database,
            export_columns: 'Po,Pt,Dn,Ur,Fk,Fp,Fl'
        };
        if (limit) {
            params.display_limit = limit;
        }
        return this.makeRequest(SEMRUSH_API_BASE_URL, params);
    }

    // Paid Results - domains in Google's paid search results for a keyword
    async getKeywordPaidResults(keyword: string, database: string, limit?: number) {
        const params: Record<string, any> = {
            type: 'phrase_adwords',
            phrase: keyword,
            database,
            export_columns: 'Dn,Ur,Vu'
        };
        if (limit) {
            params.display_limit = limit;
        }
        return this.makeRequest(SEMRUSH_API_BASE_URL, params);
    }

    // Keyword Ads History - domains that bid on a keyword in last 12 months
    async getKeywordAdsHistory(keyword: string, database: string, limit?: number) {
        const params: Record<string, any> = {
            type: 'phrase_adwords_historical',
            phrase: keyword,
            database,
            export_columns: 'Dn,Dt,Po,Ur,Tt,Ds,Vu'
        };
        if (limit) {
            params.display_limit = limit;
        }
        return this.makeRequest(SEMRUSH_API_BASE_URL, params);
    }

    // Broad Match Keywords - broad matches and alternative search queries
    async getBroadMatchKeywords(keyword: string, database: string, limit?: number) {
        const params: Record<string, any> = {
            type: 'phrase_fullsearch',
            phrase: keyword,
            database,
            export_columns: 'Ph,Nq,Cp,Co,Nr,Td,Fk,In,Kd'
        };
        if (limit) {
            params.display_limit = limit;
        }
        return this.makeRequest(SEMRUSH_API_BASE_URL, params);
    }

    // Phrase Questions - question-based keywords related to a term
    async getPhraseQuestions(keyword: string, database: string, limit?: number) {
        const params: Record<string, any> = {
            type: 'phrase_questions',
            phrase: keyword,
            database,
            export_columns: 'Ph,Nq,Cp,Co,Nr,Td,In,Kd'
        };
        if (limit) {
            params.display_limit = limit;
        }
        return this.makeRequest(SEMRUSH_API_BASE_URL, params);
    }

    // Keyword Difficulty - estimates difficulty of ranking in top 10
    async getKeywordDifficulty(keywords: string[], database: string) {
        return this.makeRequest(SEMRUSH_API_BASE_URL, {
            type: 'phrase_kdi',
            phrase: keywords.join(';'),
            database,
            export_columns: 'Ph,Kd'
        });
    }

    // Traffic Analytics (.Trends API) - Requires separate subscription
    async getTrafficSummary(domains: string[], country = 'us') {
        return this.makeRequest(TRENDS_API_BASE_URL + 'summary', {
            domains: domains.join(','),
            country,
            date: 'all'
        });
    }

    async getTrafficSources(domain: string, country = 'us') {
        return this.makeRequest(TRENDS_API_BASE_URL + 'sources', {
            domain,
            country,
            date: 'all'
        });
    }

    // Utility to check API units balance
    async getApiUnitsBalance() {
        return this.makeRequest(SEMRUSH_API_BASE_URL, {
            type: 'api_units'
        });
    }
}

// Export a singleton instance
export const semrushApi = new SemrushApiClient();
