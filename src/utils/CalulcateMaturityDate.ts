import { maturityDate as computeMaturity } from '@/utils/lifecycleShared';

// Define the allowed tenure types
type TenureType = 'months' | 'years';

// Define the return type for the formatted maturity date
interface MaturityDateResult {
    investmentDate: string;
    maturityDate: string;
    maturityDateFormatted: string;
}

export function calculateMaturityDate(
    investmentDate: string | Date, 
    investmentDuration: number, 
    tenureType: TenureType
): Date {
    // Parse the investment date string
    const startDate = new Date(investmentDate);

    // Check if the date is valid
    if (isNaN(startDate.getTime())) {
        throw new Error('Invalid investment date');
    }

    if (tenureType !== 'months' && tenureType !== 'years') {
        throw new Error('Invalid tenure type. Must be "months" or "years"');
    }
    // One maturity rule everywhere (utils/lifecycleShared.ts): UTC, clamped at month end.
    return new Date(`${computeMaturity(startDate, investmentDuration, tenureType)}T00:00:00Z`);
}

// Helper function to format date nicely
export function formatMaturityDate(
    investmentDate: string | Date, 
    investmentDuration: number, 
    tenureType: TenureType
): MaturityDateResult {
    const maturity = calculateMaturityDate(investmentDate, investmentDuration, tenureType);
    return {
        investmentDate: typeof investmentDate === 'string' ? investmentDate : investmentDate.toISOString().split('T')[0],
        maturityDate: maturity.toISOString().split('T')[0],
        maturityDateFormatted: maturity.toLocaleDateString('en-US', {
            year: 'numeric',
            month: 'long',
            day: 'numeric'
        })
    };
}