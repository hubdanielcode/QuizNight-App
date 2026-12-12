import { timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { fetchGames, getGameQuestionTheme } from "@/lib/fetchers/getGameQuestion";
import { fetchMovies, getMovieQuestionTheme } from "@/lib/fetchers/getMovieQuestion";
import { fetchMusics, getMusicQuestionTheme } from "@/lib/fetchers/getMusicQuestion";
import { prisma } from "@/lib/prisma";
import { QuestionCategory, QuestionType, ReasonWhyGameEnded } from "@/prisma/generated/prisma/enums";
import { z } from "zod";

/* - Endpoint controlado exclusivo para simulação do GeneraThor (fluxo de jogadores reais permanece 100% intacto) - */

const simulationPayloadSchema = z.object({
  action: z.literal("simulate_round"),
  category: z.enum(["jogos", "filmes", "musicas"]),
  correctAnswersCount: z.number().int().min(0).max(8).default(2),
  endReason: z.enum(["wrongAnswer", "timesUp", "leftGame"]).default("wrongAnswer"),
});

// Valida o header Authorization: Bearer <segredo> em tempo constante para restringir o uso ao GeneraThor.

const isValidSimulationRequest = (authorizationHeader: string | null) => {
  const configuredSecret = process.env.GENERATHOR_SIMULATION_SECRET?.trim() ?? "";

  if (configuredSecret.length < 32 || !authorizationHeader) {
    return false;
  }

  const bearerMatch = authorizationHeader.match(/^Bearer\s+(.+)$/i);

  if (!bearerMatch?.[1]) {
    return false;
  }

  const expectedBuffer = Buffer.from(configuredSecret);
  const receivedBuffer = Buffer.from(bearerMatch[1].trim());

  if (expectedBuffer.length !== receivedBuffer.length) {
    return false;
  }

  return timingSafeEqual(expectedBuffer, receivedBuffer);
};

// Busca uma pergunta real da categoria usando os mesmos fetchers do QuizNight com fallback seguro caso a API externa oscile.

const buildSimulatedQuestion = async (category: "jogos" | "filmes" | "musicas") => {
  try {
    if (category === "jogos") {
      const games = await fetchGames();
      return await getGameQuestionTheme(games);
    }

    if (category === "filmes") {
      const movies = await fetchMovies();
      return await getMovieQuestionTheme(movies);
    }

    const musics = await fetchMusics();
    return await getMusicQuestionTheme(musics);
  } catch {
    if (category === "jogos") {
      return {
        questionType: "aboutGameReleaseYear",
        title: "Em qual ano foi lançado The Witcher 3: Wild Hunt?",
        imageUrl: null,
        possibleAnswers: ["2013", "2015", "2017", "2019"],
        rightAnswer: "2015",
      };
    }

    if (category === "filmes") {
      return {
        questionType: "aboutMovieDirectorName",
        title: "Quem dirigiu o filme Interestelar?",
        imageUrl: null,
        possibleAnswers: ["Christopher Nolan", "Denis Villeneuve", "Ridley Scott", "James Cameron"],
        rightAnswer: "Christopher Nolan",
      };
    }

    return {
      questionType: "aboutArtistName",
      title: "Qual banda lançou o álbum Abbey Road?",
      imageUrl: null,
      possibleAnswers: ["The Beatles", "Pink Floyd", "Queen", "Led Zeppelin"],
      rightAnswer: "The Beatles",
    };
  }
};

export async function POST(request: NextRequest) {
  if (!isValidSimulationRequest(request.headers.get("authorization"))) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const rawBody = await request.json().catch(() => null);
  const parsed = simulationPayloadSchema.safeParse(rawBody);

  if (!parsed.success) {
    return NextResponse.json({ error: "invalid_payload" }, { status: 400 });
  }

  const { category, correctAnswersCount, endReason } = parsed.data;

  try {
    const createdSession = await prisma.quizSession.create({
      data: {
        score: correctAnswersCount,
        sessionStatus: "finished",
        reasonWhyGameEnded: endReason as ReasonWhyGameEnded,
      },
    });

    const totalQuestions = endReason === "wrongAnswer" ? correctAnswersCount + 1 : Math.max(1, correctAnswersCount);

    for (let questionIndex = 0; questionIndex < totalQuestions; questionIndex += 1) {
      const isFinalWrongQuestion = endReason === "wrongAnswer" && questionIndex === totalQuestions - 1;
      const questionTheme = await buildSimulatedQuestion(category);
      const possibleAnswers = questionTheme.possibleAnswers.map((answer) => answer.toString());
      const rightAnswer = questionTheme.rightAnswer.toString();
      const wrongAnswer = possibleAnswers.find((option) => option !== rightAnswer) ?? rightAnswer;
      const selectedAnswer =
        endReason === "timesUp" && questionIndex === totalQuestions - 1
          ? null
          : isFinalWrongQuestion
            ? wrongAnswer
            : rightAnswer;

      await prisma.question.create({
        data: {
          questionCategory: category as QuestionCategory,
          questionType: questionTheme.questionType as QuestionType,
          title: questionTheme.title,
          imageUrl: "imageUrl" in questionTheme ? questionTheme.imageUrl : null,
          possibleAnswers,
          rightAnswer,
          selectedAnswer,
          sessionId: createdSession.sessionId,
        },
      });
    }

    return NextResponse.json(
      {
        ok: true,
        sessionId: createdSession.sessionId,
        category,
        score: correctAnswersCount,
        questionsCreated: totalQuestions,
        endReason,
      },
      { status: 201 },
    );
  } catch {
    return NextResponse.json({ error: "simulation_failed" }, { status: 500 });
  }
}
